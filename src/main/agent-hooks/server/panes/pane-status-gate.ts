import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import {
  isHookRootEvidenceUnavailable,
  needsHookRootEvidence,
  readHookProcessVerdict
} from '#shared/agent-hook-listener/presence/agent-hook-owner-presence'
import { isNewTurnEvent } from '#shared/agent-hook-listener/provider-event-routing'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { launchTokenHash } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type {
  AgentProcessIdentity,
  AgentProcessPresence
} from '#shared/agent-status/process/agent-process-presence'
import { movePaneEntry } from '../persistence/revisioned-map'
import type { PaneKeyAliases } from './pane-key-aliases'
import type { PaneRetirementFences } from './pane-retirement-fences'
import type { TerminalPaneHost } from './terminal-pane-host'

export type AgentStatusDispositionEvent = {
  source?: AgentHookSource
  /** Distinguish absent legacy source from unknown or malformed wire values. */
  rawSource?: unknown
  hookEventName?: string
  isReplay?: boolean
  hasExplicitPrompt?: boolean
  /** A new native turn id opened a turn ahead of its prompt event. */
  opensTurn?: boolean
  launchToken?: string
  /** Host/workspace provenance matched internally to a retained authority commitment. */
  retainedLaunchTokenHash?: string
  /** Foreground argv proves a fresh agent command. */
  processNewTurn?: boolean
  /** Local hook sender process, checked against this host's cached pane-root verdict. */
  localProcess?: AgentProcessIdentity
  /** Execution host proved the sender is this pane's live foreground root agent process. */
  processRooted?: boolean
  /** This host could not read what binds the sender to its pane (e.g. on Windows), so a live SessionStart cannot prove root. */
  rootEvidenceUnavailable?: boolean
  /** Defers lifting a non-foreign restart fence until downstream admission commits the status row. */
  onDeferTokenlessFenceLift?: (lift: () => void) => void
}

type RestartToken = { hash: string; allowRetainedOwner?: true }
type Disposition = 'accept' | 'restart' | 'suppress'
type HookDisposition = {
  disposition: Disposition
  liftRestartTokenFence?: () => void
}

/** Only a live tokenless Claude hook lifts a restart fence, and never one held for a retained launch. */
function mayLiftTokenlessFence(
  event: AgentStatusDispositionEvent,
  tokenFence: RestartToken
): boolean {
  return (
    !tokenFence.allowRetainedOwner &&
    event.source === 'claude' &&
    event.isReplay !== true &&
    !event.launchToken?.trim() &&
    event.onDeferTokenlessFenceLift !== undefined
  )
}

/** Reusable panes revive on provider boundaries; older missing sources and future unknown sources need distinct fallbacks. */
function isProviderBoundary(event: AgentStatusDispositionEvent): boolean {
  if (event.source !== undefined) {
    return event.opensTurn === true || isNewTurnEvent(event.source, event.hookEventName)
  }
  if (event.rawSource === undefined) {
    // Older relays omit source; retain their literal boundary fallback.
    return event.hookEventName === 'UserPromptSubmit' || event.hookEventName === 'SessionStart'
  }
  // Unknown providers may use any boundary; false revival expires, but permanent suppression strands the pane.
  return typeof event.rawSource === 'string' && event.rawSource.trim().length > 0
}

/** OpenCode MessagePart carries mid-session prompts; mimo-code has no SessionStart. */
function isOpenCodeFamilyPrompt(event: AgentStatusDispositionEvent): boolean {
  return (
    (event.source === 'opencode' || event.source === 'opencode2' || event.source === 'mimo-code') &&
    event.hookEventName === 'MessagePart' &&
    event.hasExplicitPrompt === true
  )
}

function startsNewRun(event: AgentStatusDispositionEvent): boolean {
  return isProviderBoundary(event) || isOpenCodeFamilyPrompt(event) || event.processNewTurn === true
}

/** Decides whether a report may write its pane's status, or revives a retired pane. */
export class PaneStatusGate {
  /** The launch each revived pane belongs to; hooks of any other launch stay out. */
  private readonly restartTokens = new Map<string, RestartToken>()

  constructor(
    private readonly state: HookListenerState,
    private readonly aliases: PaneKeyAliases,
    private readonly fences: PaneRetirementFences,
    private readonly terminals?: Pick<TerminalPaneHost, 'heldLaunchToken'>
  ) {}

  private liftTokenlessRestartFence(ownerPaneKey: string, tokenFence: RestartToken): void {
    const currentPaneKey = this.aliases.resolve(ownerPaneKey)
    if (this.restartTokens.get(currentPaneKey) === tokenFence) {
      this.restartTokens.delete(currentPaneKey)
    }
  }

  decideHook(
    paneKey: string,
    event: AgentStatusDispositionEvent & {
      payloadAgentType?: AgentType
      agentPresence?: AgentProcessPresence
      shownRow?: AgentHookEventPayload
      isLocal?: boolean
      remoteRooted?: boolean
    }
  ): HookDisposition {
    let liftRestartTokenFence: (() => void) | undefined
    const claudeLive =
      event.source === 'claude' &&
      event.payloadAgentType === 'claude' &&
      event.agentPresence?.ended !== true
    const processRooted =
      claudeLive &&
      event.remoteRooted === true &&
      event.agentPresence?.agent === 'claude' &&
      needsHookRootEvidence(event.shownRow, event.agentPresence.process)
    const disposition = this.decide(paneKey, {
      ...event,
      localProcess: claudeLive && event.isLocal === true ? event.agentPresence?.process : undefined,
      processRooted,
      rootEvidenceUnavailable:
        claudeLive && event.isLocal === true && event.rootEvidenceUnavailable === true,
      onDeferTokenlessFenceLift: (lift) => {
        liftRestartTokenFence = lift
      }
    })
    return { disposition, liftRestartTokenFence }
  }

  decideLocalHook(
    source: AgentHookSource,
    event: AgentHookEventPayload,
    hasRootEvidenceReader: boolean
  ): HookDisposition {
    return this.decideHook(event.paneKey, {
      source,
      hookEventName: event.hookEventName,
      isReplay: event.isReplay,
      hasExplicitPrompt: event.hasExplicitPrompt,
      opensTurn: event.opensTurn,
      launchToken: event.launchToken,
      payloadAgentType: event.payload.agentType,
      agentPresence: event.agentPresence,
      isLocal: true,
      rootEvidenceUnavailable:
        !hasRootEvidenceReader ||
        isHookRootEvidenceUnavailable(this.state, this.aliases.resolve(event.paneKey), event)
    })
  }

  decide(paneKey: string, event?: AgentStatusDispositionEvent): Disposition {
    const ownerPaneKey = this.aliases.resolve(paneKey)
    const paneRetired = this.fences.isPaneClosed(paneKey) || this.fences.isPaneClosed(ownerPaneKey)
    if (this.fences.isShut(ownerPaneKey)) {
      return 'suppress'
    }
    const reportToken = event?.launchToken?.trim()
    const heldToken = reportToken ? this.terminals?.heldLaunchToken(ownerPaneKey) : undefined
    if (heldToken) {
      if (reportToken !== heldToken) {
        // OpenCode 1 and MiMo Code shared servers keep the token they started with.
        if (event?.source !== 'opencode' && event?.source !== 'mimo-code') {
          return 'suppress'
        }
      } else if (!paneRetired) {
        return 'accept'
      }
    }
    if (!paneRetired) {
      return this.decideOpenPane(ownerPaneKey, event)
    }
    if (event?.source === 'omp' && this.fences.hasSplitFence(ownerPaneKey)) {
      return 'suppress'
    }
    if (!event || !startsNewRun(event) || event.isReplay === true) {
      return 'suppress'
    }
    this.fences.reopenPane(paneKey)
    this.fences.reopenPane(ownerPaneKey)
    this.fenceToLaunch(ownerPaneKey, event.launchToken)
    return 'restart'
  }

  private decideOpenPane(
    ownerPaneKey: string,
    event: AgentStatusDispositionEvent | undefined
  ): Disposition {
    const tokenFence = this.restartTokens.get(ownerPaneKey)
    if (!event || !tokenFence) {
      return 'accept'
    }
    // Live SessionStart re-fences a deferred retirement; recurring prompts could revive a stale owner.
    const isLiveSessionStart = event.hookEventName === 'SessionStart' && event.isReplay !== true
    if (isLiveSessionStart && event.launchToken?.trim()) {
      this.fenceToLaunch(ownerPaneKey, event.launchToken)
      return 'accept'
    }
    const mayLiftFence = mayLiftTokenlessFence(event, tokenFence)
    const processRooted = mayLiftFence && this.isProcessRooted(ownerPaneKey, event)
    if (
      isLiveSessionStart &&
      mayLiftFence &&
      (processRooted || event.rootEvidenceUnavailable === true)
    ) {
      return this.acceptOnceFenceLifts(ownerPaneKey, tokenFence, event)
    }
    if (event.processNewTurn === true) {
      // Admit the run without lifting the fence: argv carries no token, so stale hooks stay fenced.
      return !tokenFence.allowRetainedOwner || event.retainedLaunchTokenHash === tokenFence.hash
        ? 'accept'
        : 'suppress'
    }
    if (processRooted) {
      return this.acceptOnceFenceLifts(ownerPaneKey, tokenFence, event)
    }
    const tokenHash = event.retainedLaunchTokenHash ?? launchTokenHash(event.launchToken)
    return tokenHash === tokenFence.hash ? 'accept' : 'suppress'
  }

  /** The host proved the sender is this pane's own live agent, not a process nested under it. */
  private isProcessRooted(ownerPaneKey: string, event: AgentStatusDispositionEvent): boolean {
    return (
      event.processRooted === true ||
      (event.localProcess !== undefined &&
        readHookProcessVerdict(this.state, this.state.lastStatusByPaneKey.get(ownerPaneKey), {
          paneKey: ownerPaneKey,
          process: event.localProcess
        }) === 'root')
    )
  }

  /** The fence lifts only once downstream admission commits. */
  private acceptOnceFenceLifts(
    ownerPaneKey: string,
    tokenFence: RestartToken,
    event: AgentStatusDispositionEvent
  ): 'accept' {
    event.onDeferTokenlessFenceLift?.(() =>
      this.liftTokenlessRestartFence(ownerPaneKey, tokenFence)
    )
    return 'accept'
  }

  /** Fence the revived status by launch token without restoring retired orchestration authority. */
  private fenceToLaunch(ownerPaneKey: string, launchToken: string | undefined): void {
    const hash = launchTokenHash(launchToken)
    if (hash) {
      this.restartTokens.set(ownerPaneKey, { hash })
    } else {
      this.restartTokens.delete(ownerPaneKey)
    }
  }

  restartRetired(paneKey: string): {
    paneKey: string
    authorityRestartId?: string
  } {
    const authorityRestartId = this.fences.takeRestartId(paneKey)
    if (!authorityRestartId) {
      return { paneKey }
    }
    this.fences.restorePane(paneKey)
    const ownerPaneKey = this.aliases.resolve(paneKey)
    if (ownerPaneKey !== paneKey) {
      const tokenHash = this.restartTokens.get(paneKey)
      this.restartTokens.delete(paneKey)
      if (tokenHash) {
        this.restartTokens.set(ownerPaneKey, tokenHash)
      }
    }
    return { paneKey: ownerPaneKey, authorityRestartId }
  }

  restartFenceOf(paneKey: string): Readonly<RestartToken> | undefined {
    return this.restartTokens.get(paneKey)
  }

  /** Only the retained launch's own hooks may report in the pane again. */
  fenceToRetainedLaunch(paneKey: string, hash: string): void {
    this.restartTokens.set(paneKey, { hash, allowRetainedOwner: true })
  }

  liftRestartFence(paneKey: string): void {
    this.restartTokens.delete(paneKey)
  }

  clear(): void {
    this.restartTokens.clear()
  }

  moveToken(from: string, toPaneKey: string): void {
    if (!movePaneEntry(this.restartTokens, from, toPaneKey)) {
      this.restartTokens.delete(toPaneKey)
    }
  }
}
