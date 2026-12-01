import { createHash } from 'node:crypto'

import { readHookProcessVerdict } from '../../../shared/agent-hook-listener/presence/agent-hook-owner-presence'
import { isNewTurnEvent } from '../../../shared/agent-hook-listener/provider-event-routing'
import type { AgentProcessIdentity } from '../../../shared/agent-status/process/agent-process-presence'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../shared/workspace-layout/stable-pane-id'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import {
  CLOSED_AGENT_STATUS_PANE_KEYS_MAX,
  CLOSED_AGENT_STATUS_TAB_IDS_MAX,
  RETIRED_PANE_FENCES_MAX
} from './server-constants'
import type { RetiredPaneAlias, RetiredPaneFence } from './server-types'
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

  protected getAgentStatusDisposition(
    paneKey: string,
    event?: {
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
      /** Execution host cannot bind process roots (e.g. Windows), so live SessionStart cannot prove root. */
      rootEvidenceUnavailable?: boolean
    }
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
      const processRooted =
        tokenFence !== undefined &&
        (event?.processRooted === true ||
          (event?.localProcess !== undefined &&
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
        // A manually-started (tokenless) session lifts a restart fence when rooted or on rootless hosts; never lift a foreign-owner fence.
        if (
          !tokenFence.allowRetainedOwner &&
          (processRooted || event.rootEvidenceUnavailable === true)
        ) {
          this.restartedStatusLaunchTokenHashByPaneKey.delete(ownerPaneKey)
          return 'accept'
        }
      }
      if (event && tokenFence) {
        if (event.processNewTurn === true) {
          if (!tokenFence.allowRetainedOwner) {
            this.restartedStatusLaunchTokenHashByPaneKey.delete(ownerPaneKey)
            return 'accept'
          }
          return event.retainedLaunchTokenHash === tokenFence.hash ? 'accept' : 'suppress'
        }
        const launchToken = event.launchToken?.trim()
        if (
          !launchToken &&
          event.isReplay !== true &&
          processRooted &&
          !tokenFence.allowRetainedOwner
        ) {
          this.restartedStatusLaunchTokenHashByPaneKey.delete(ownerPaneKey)
          return 'accept'
        }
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
