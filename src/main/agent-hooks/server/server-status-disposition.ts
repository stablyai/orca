import { createHash } from 'node:crypto'

import {
  needsHookRootEvidence,
  readHookProcessVerdict
} from '../../../shared/agent-hook-listener/presence/agent-hook-owner-presence'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { AgentProcessPresence } from '../../../shared/agent-status/process/agent-process-presence'
import { isNewTurnEvent } from '../../../shared/agent-hook-listener/provider-event-routing'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import {
  CLOSED_AGENT_STATUS_PANE_KEYS_MAX,
  CLOSED_AGENT_STATUS_TAB_IDS_MAX,
  RETIRED_PANE_FENCES_MAX
} from './server-constants'
import type {
  AgentStatusDispositionEvent,
  RetiredPaneAlias,
  RetiredPaneFence
} from './server-types'
import { AgentHookServerCodexQuestionSkip } from './server-codex-question-skip'

export abstract class AgentHookServerStatusDisposition extends AgentHookServerCodexQuestionSkip {
  protected markTabClosedForAgentStatus(tabId: string): void {
    // Refresh insertion order so only the oldest closed tabs are evicted.
    this.closedAgentStatusTabIds.delete(tabId)
    this.closedAgentStatusTabIds.add(tabId)
    for (const key of this.state.lastStatusByPaneKey.keys()) {
      if (
        (parsePaneKey(key)?.tabId ?? parseLegacyNumericPaneKey(key)?.tabId) === tabId &&
        !this.retiredPaneFencesByKey.has(key)
      ) {
        this.recordRetiredPaneFence(new Set([key]), [])
      }
    }
    for (const [key, fence] of this.retiredPaneFencesByKey) {
      const ownerTabId = parsePaneKey(key)?.tabId ?? parseLegacyNumericPaneKey(key)?.tabId
      if (ownerTabId === tabId) {
        fence.retirementIdsByPaneKey = {}
        fence.closed = true
      }
    }
    while (this.closedAgentStatusTabIds.size > CLOSED_AGENT_STATUS_TAB_IDS_MAX) {
      const oldest = this.closedAgentStatusTabIds.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.closedAgentStatusTabIds.delete(oldest)
    }
  }

  private liftTokenlessRestartFence(
    ownerPaneKey: string,
    tokenFence: { hash: string; allowRetainedOwner?: true }
  ): void {
    const currentPaneKey = this.resolvePaneKeyAlias(ownerPaneKey)
    if (this.restartedStatusLaunchTokenHashByPaneKey.get(currentPaneKey) === tokenFence) {
      this.restartedStatusLaunchTokenHashByPaneKey.delete(currentPaneKey)
    }
  }

  protected resolveHookStatusDisposition(
    paneKey: string,
    event: AgentStatusDispositionEvent & {
      payloadAgentType?: AgentType
      agentPresence?: AgentProcessPresence
      shownRow?: AgentHookEventPayload
      isLocal?: boolean
      remoteRooted?: boolean
    }
  ): { disposition: 'accept' | 'restart' | 'suppress'; liftRestartTokenFence?: () => void } {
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
    const disposition = this.getAgentStatusDisposition(paneKey, {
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

  protected resolveLocalHookStatusDisposition(
    source: AgentHookSource,
    event: AgentHookEventPayload,
    rootEvidenceUnavailable: boolean
  ): { disposition: 'accept' | 'restart' | 'suppress'; liftRestartTokenFence?: () => void } {
    return this.resolveHookStatusDisposition(event.paneKey, {
      source,
      hookEventName: event.hookEventName,
      isReplay: event.isReplay,
      hasExplicitPrompt: event.hasExplicitPrompt,
      opensTurn: event.opensTurn,
      launchToken: event.launchToken,
      payloadAgentType: event.payload.agentType,
      agentPresence: event.agentPresence,
      isLocal: true,
      rootEvidenceUnavailable
    })
  }

  protected getAgentStatusDisposition(
    paneKey: string,
    event?: AgentStatusDispositionEvent
  ): 'accept' | 'restart' | 'suppress' {
    const ownerPaneKey = this.resolvePaneKeyAlias(paneKey)
    const paneRetired =
      this.closedAgentStatusPaneKeys.has(paneKey) ||
      this.closedAgentStatusPaneKeys.has(ownerPaneKey)
    const tabId =
      parsePaneKey(ownerPaneKey)?.tabId ?? parseLegacyNumericPaneKey(ownerPaneKey)?.tabId
    if (
      (tabId && this.closedAgentStatusTabIds.has(tabId)) ||
      this.retiredPaneFencesByKey.get(ownerPaneKey)?.closed
    ) {
      return 'suppress'
    }
    const retirementFence = this.retiredPaneFencesByKey.get(ownerPaneKey)
    if (
      paneRetired &&
      event?.source === 'omp' &&
      retirementFence?.aliases.some(
        ({ physicalPaneKey, entry }) =>
          this.retiredPaneFencesByKey.get(physicalPaneKey) !== retirementFence ||
          this.retiredPaneFencesByKey.get(entry.stablePaneKey) !== retirementFence
      )
    ) {
      return 'suppress'
    }
    if (!paneRetired) {
      const tokenFence = this.restartedStatusLaunchTokenHashByPaneKey.get(ownerPaneKey)
      const canLiftTokenlessFence =
        tokenFence !== undefined &&
        !tokenFence.allowRetainedOwner &&
        event?.source === 'claude' &&
        event.isReplay !== true &&
        !event.launchToken?.trim() &&
        event.onDeferTokenlessFenceLift !== undefined
      const processRooted =
        canLiftTokenlessFence &&
        (event.processRooted === true ||
          (event.localProcess !== undefined &&
            readHookProcessVerdict(this.state, this.state.lastStatusByPaneKey.get(ownerPaneKey), {
              paneKey: ownerPaneKey,
              process: event.localProcess
            }) === 'root'))
      // Live SessionStart re-fences a deferred retirement; recurring prompts could revive a stale owner.
      if (
        event?.hookEventName === 'SessionStart' &&
        event.isReplay !== true &&
        tokenFence !== undefined
      ) {
        const startedLaunchToken = event.launchToken?.trim()
        if (startedLaunchToken) {
          this.restartedStatusLaunchTokenHashByPaneKey.set(ownerPaneKey, {
            hash: createHash('sha256').update(startedLaunchToken).digest('hex')
          })
          return 'accept'
        }
        // Only tokenless Claude lifts a non-foreign restart fence, and only once downstream admission commits.
        if (canLiftTokenlessFence && (processRooted || event.rootEvidenceUnavailable === true)) {
          event.onDeferTokenlessFenceLift?.(() =>
            this.liftTokenlessRestartFence(ownerPaneKey, tokenFence)
          )
          return 'accept'
        }
      }
      if (event && tokenFence) {
        if (event.processNewTurn === true) {
          // Admit the run without lifting the fence: argv carries no token, so stale hooks stay fenced.
          return !tokenFence.allowRetainedOwner || event.retainedLaunchTokenHash === tokenFence.hash
            ? 'accept'
            : 'suppress'
        }
        if (canLiftTokenlessFence && processRooted) {
          event.onDeferTokenlessFenceLift?.(() =>
            this.liftTokenlessRestartFence(ownerPaneKey, tokenFence)
          )
          return 'accept'
        }
        const launchToken = event.launchToken?.trim()
        const tokenHash =
          event.retainedLaunchTokenHash ??
          (launchToken ? createHash('sha256').update(launchToken).digest('hex') : undefined)
        if (tokenHash !== tokenFence.hash) {
          return 'suppress'
        }
      }
      return 'accept'
    }
    // Reusable panes revive on provider boundaries; older missing sources and future unknown sources need distinct fallbacks.
    const isNewTurn =
      event?.source !== undefined
        ? event.opensTurn === true || isNewTurnEvent(event.source, event.hookEventName)
        : typeof event?.rawSource === 'string' && event.rawSource.trim().length > 0
          ? // Unknown providers may use any boundary; false revival expires, but permanent suppression strands the pane.
            true
          : event?.rawSource === undefined
            ? // Older relays omit source; retain their literal boundary fallback.
              event?.hookEventName === 'UserPromptSubmit' || event?.hookEventName === 'SessionStart'
            : false
    // OpenCode MessagePart carries mid-session prompts; mimo-code has no SessionStart.
    const freshOpenCodeFamilyPrompt =
      (event?.source === 'opencode' || event?.source === 'mimo-code') &&
      event.hookEventName === 'MessagePart' &&
      event.hasExplicitPrompt === true
    // Fence the revived status by launch token without restoring retired orchestration authority.
    if (
      (isNewTurn || freshOpenCodeFamilyPrompt || event?.processNewTurn === true) &&
      event?.isReplay !== true
    ) {
      this.closedAgentStatusPaneKeys.delete(paneKey)
      this.closedAgentStatusPaneKeys.delete(ownerPaneKey)
      const launchToken = event?.launchToken?.trim()
      if (launchToken) {
        this.restartedStatusLaunchTokenHashByPaneKey.set(ownerPaneKey, {
          hash: createHash('sha256').update(launchToken).digest('hex')
        })
      } else {
        this.restartedStatusLaunchTokenHashByPaneKey.delete(ownerPaneKey)
      }
      return 'restart'
    }
    return 'suppress'
  }

  protected logAgentStatusSuppressed(paneKey: string, source?: AgentHookSource): void {
    const ownerPaneKey = this.resolvePaneKeyAlias(paneKey)
    const tabId =
      parsePaneKey(ownerPaneKey)?.tabId ?? parseLegacyNumericPaneKey(ownerPaneKey)?.tabId
    console.debug('[agent-hooks] agent-status-suppressed', {
      tabId,
      paneKey: ownerPaneKey,
      source
    })
  }

  // Detached fences can span tabs; resolve stable and legacy keys for the closed-tab check.
  protected isClosedAgentStatusTabForPaneKey(paneKey: string): boolean {
    const tabId =
      parsePaneKey(paneKey)?.tabId ?? parseLegacyNumericPaneKey(paneKey)?.tabId ?? undefined
    return tabId !== undefined && this.closedAgentStatusTabIds.has(tabId)
  }

  protected takeRetiredPaneRestartId(paneKey: string): string | undefined {
    const fence = this.retiredPaneFencesByKey.get(paneKey)
    const id = fence?.retirementIdsByPaneKey[paneKey]
    if (fence) {
      fence.retirementIdsByPaneKey = {}
    }
    return id
  }

  protected recordRetiredPaneFence(
    paneKeys: ReadonlySet<string>,
    aliases: readonly RetiredPaneAlias[],
    retirementId?: string
  ): void {
    const closed = [...paneKeys].some(
      (key) =>
        this.retiredPaneFencesByKey.get(key)?.closed || this.isClosedAgentStatusTabForPaneKey(key)
    )
    const retirementIdsByPaneKey: Record<string, string> = {}
    for (const key of paneKeys) {
      const id = closed ? undefined : retirementId
      if (id) {
        retirementIdsByPaneKey[key] = id
      }
    }
    const fence: RetiredPaneFence = {
      paneKeys: [...paneKeys],
      aliases,
      retirementIdsByPaneKey,
      ...(closed ? { closed: true as const } : {})
    }
    for (const key of paneKeys) {
      // Refresh insertion order so only the oldest fences are evicted.
      this.retiredPaneFencesByKey.delete(key)
      this.retiredPaneFencesByKey.set(key, fence)
    }
    while (this.retiredPaneFencesByKey.size > RETIRED_PANE_FENCES_MAX) {
      const oldest = this.retiredPaneFencesByKey.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.retiredPaneFencesByKey.delete(oldest)
    }
  }

  protected markPaneClosedForAgentStatus(paneKey: string): void {
    this.closedAgentStatusPaneKeys.delete(paneKey)
    this.closedAgentStatusPaneKeys.add(paneKey)
    while (this.closedAgentStatusPaneKeys.size > CLOSED_AGENT_STATUS_PANE_KEYS_MAX) {
      const oldest = this.closedAgentStatusPaneKeys.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.closedAgentStatusPaneKeys.delete(oldest)
    }
  }
}
