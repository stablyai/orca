import type { ExactTerminalStopResult } from '#shared/rpc-contract/terminal/terminal-rpc-results'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { terminalInputActivityStoreFor } from '@/store/keyed-subscriptions/terminal-input-activity-store'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  restorePtyDataHandlersAfterFailedShutdown,
  unregisterPtyDataHandlers,
  type PtyDataHandlerShutdownSnapshot
} from '@/components/terminal-pane/pty-transport/shutdown/pty-shutdown-data-suspension'
import { shutdownBufferCaptures } from '@/store/terminals/sleep/shutdown-buffer-captures'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { collectSleepingAgentSessionRecordsForWorktree } from '../../slices/agent-status/sleep-recovery/agent-status-recovery-collection'
import type { TerminalSlice } from '../terminal-state'
import { equalStringSets, sortedUniquePtyIds } from '../pty/terminal-pty-identities'
import { resolveTerminalPtyOwner } from '@/lib/workspace/ownership/terminal-worktree-route'
import { resolveTerminalTeardownOwner } from './terminal-teardown-owner'
import { settleAttentionRemovedBy } from '../../slices/workspace-attention/attention-removal-follow-up'
import { recordPaneSleepThroughLayoutOwner } from './terminal-sleep-layout-owner'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'

type SleepingPane = Parameters<TerminalSlice['shutdownCompletedAgentPaneForHibernation']>[1]

/** Stops the pane's terminal on its server; throws unless that server proves it stopped. */
async function stopOnServer(
  worktreeId: string,
  environmentId: string | null,
  expectedPtyIds: string[]
): Promise<void> {
  if (!environmentId) {
    throw new Error('missing_runtime_for_exact_terminal_stop')
  }
  const result: ExactTerminalStopResult = await callRuntimeRpc(
    { kind: 'environment', environmentId },
    'terminal.stopExact',
    {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      expectedPtyIds,
      keepHistory: true,
      targetOnly: true
    },
    { timeoutMs: 15000 }
  )
  const stoppedPtyIds = sortedUniquePtyIds(result.stoppedPtyIds)
  const livePtyIds = sortedUniquePtyIds(result.livePtyIds)
  const targetWasLive = expectedPtyIds.every((ptyId) => livePtyIds.includes(ptyId))
  if (!equalStringSets(stoppedPtyIds, expectedPtyIds) || !targetWasLive) {
    throw new Error('exact_terminal_stop_mismatch')
  }
  if (result.postStopVerified !== true) {
    throw new Error(result.postStopFailure ?? 'exact_terminal_stop_unverified')
  }
}

/** Kills a terminal of this computer; returns its suspended handlers for the caller to commit. */
async function killLocalPty(ptyId: string): Promise<PtyDataHandlerShutdownSnapshot[]> {
  // Why: pty.kill can flush final data before exit; unregister first so stale handlers can't fire phantom notifications during hibernation.
  const handlers = unregisterPtyDataHandlers([ptyId])
  try {
    await window.api.pty.kill(ptyId, { keepHistory: true })
  } catch (err) {
    restorePtyDataHandlersAfterFailedShutdown(handlers)
    throw err
  }
  return handlers
}

/** The store once the pane's terminal is gone; the tab's other panes keep theirs. */
function stateAfterPaneSleep(
  s: AppState,
  worktreeId: string,
  { paneKey, tabId, ptyId }: SleepingPane
): Partial<AppState> {
  const remainingPtyIds = (s.ptyIdsByTabId[tabId] ?? []).filter((id) => id !== ptyId)
  const survivor = remainingPtyIds.at(-1) ?? null
  const tabs = s.tabsByWorktree[worktreeId] ?? []
  const tabIndex = tabs.findIndex((candidate) => candidate.id === tabId)
  const replacements: [string, typeof tabs][] = []
  if (tabIndex !== -1) {
    const tab = tabs[tabIndex]
    // Why: keep tab.ptyId pinned while it survives, as clearTabPtyId does, so launchAgent still tracks the launch pane.
    const pinned = tab.ptyId && remainingPtyIds.includes(tab.ptyId) ? tab.ptyId : survivor
    replacements.push([worktreeId, tabs.with(tabIndex, { ...tab, ptyId: pinned })])
  }
  const codexRestartNoticeByPtyId = { ...s.codexRestartNoticeByPtyId }
  delete codexRestartNoticeByPtyId[ptyId]
  // Why: promote a survivor when the hibernated pane held the relay slot, matching clearTabPtyId (#9911).
  const replacesRelay =
    remainingPtyIds.length === 0 || s.lastKnownRelayPtyIdByTabId[tabId] === ptyId
  return {
    tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, replacements),
    ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [[tabId, remainingPtyIds]]),
    lastKnownRelayPtyIdByTabId: replacesRelay
      ? replaceRecordEntries<string>(s.lastKnownRelayPtyIdByTabId, [[tabId, survivor]])
      : s.lastKnownRelayPtyIdByTabId,
    suppressedPtyExitIds: { ...s.suppressedPtyExitIds, [ptyId]: true },
    codexRestartNoticeByPtyId,
    lastTerminalInputAtByPaneKey:
      paneKey in s.lastTerminalInputAtByPaneKey
        ? replaceRecordEntries<number>(s.lastTerminalInputAtByPaneKey, [[paneKey, null]])
        : s.lastTerminalInputAtByPaneKey
  }
}

export function createTerminalPaneHibernationActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'shutdownCompletedAgentPaneForHibernation'> {
  return {
    shutdownCompletedAgentPaneForHibernation: async (worktreeId, opts) => {
      const expectedRuntimePtyIds = sortedUniquePtyIds(
        opts.expectedRuntimePtyId ? [opts.expectedRuntimePtyId] : []
      )
      const state = get()
      const worktreeOwner = resolveTerminalPtyOwner(state, worktreeId)
      const teardownOwner = resolveTerminalTeardownOwner(worktreeOwner, [opts.ptyId])
      // Use PTY owner for twins; losing bindings without an attributable host stop leaves unseen running agents.
      if (
        teardownOwner.kind === 'refused' ||
        (worktreeOwner.kind === 'ambiguous' &&
          isRemoteRuntimePtyId(opts.ptyId) &&
          expectedRuntimePtyIds.length === 0)
      ) {
        console.warn('[agent-hibernation] refusing pane hibernation: terminal owner is ambiguous', {
          worktreeId,
          paneKey: opts.paneKey
        })
        throw new Error('ambiguous_terminal_owner')
      }
      const tab = (state.tabsByWorktree[worktreeId] ?? []).find(
        (candidate) => candidate.id === opts.tabId
      )
      const parsed = parsePaneKey(opts.paneKey)
      const layout = state.terminalLayoutsByTabId[opts.tabId]
      const liveTabPtyIds = state.ptyIdsByTabId[opts.tabId] ?? []
      if (
        !tab ||
        !parsed ||
        parsed.tabId !== opts.tabId ||
        parsed.leafId !== opts.leafId ||
        layout?.ptyIdsByLeafId?.[opts.leafId] !== opts.ptyId ||
        (expectedRuntimePtyIds.length === 0 && !liveTabPtyIds.includes(opts.ptyId))
      ) {
        throw new Error('agent_hibernation_pane_binding_mismatch')
      }
      // Main refuses Agent Sleep while orchestration work waits; ask before capturing anything.
      const admission =
        expectedRuntimePtyIds.length === 0
          ? await window.api.pty.sleepAdmitted?.(opts.ptyId, opts.paneKey)
          : undefined
      if (admission?.admitted === false) {
        throw new Error('orchestration_busy')
      }
      if (admission && opts.stillEligible && !(await opts.stillEligible())) {
        throw new Error('agent_hibernation_candidate_changed')
      }
      const sleepingAgentSessionRecords = collectSleepingAgentSessionRecordsForWorktree(
        admission ? get() : state,
        worktreeId,
        {
          paneKeys: [opts.paneKey],
          captureMode: 'completed-agent-hibernation'
        }
      )
      const sleptRecord = sleepingAgentSessionRecords[opts.paneKey]
      if (!sleptRecord) {
        // Killing without a persisted resume record would strand the pane.
        throw new Error('agent_hibernation_capture_missing')
      }
      if (admission?.terminalHandle) {
        sleepingAgentSessionRecords[opts.paneKey] = {
          ...sleptRecord,
          terminalHandle: admission.terminalHandle
        }
      }
      const capture = shutdownBufferCaptures.get(opts.tabId)
      if (capture) {
        try {
          capture({ includeLocalBuffers: false })
        } catch {
          // Don't let one tab's capture failure block the pane hibernation.
        }
      }
      // Why: store sleeping records before kill, since pty:exit can arrive first.
      const sleepingRecordKeys = Object.keys(sleepingAgentSessionRecords)
      const replacedSleepingRecords: Record<string, (typeof sleepingAgentSessionRecords)[string]> =
        {}
      for (const key of sleepingRecordKeys) {
        const existing = state.sleepingAgentSessionsByPaneKey[key]
        if (existing) {
          replacedSleepingRecords[key] = existing
        }
      }
      const rollbackTargetShutdownState = (): void => {
        set((s) => {
          const next = { ...s.suppressedPtyExitIds }
          // Why the renderer id: pane transports emit it on exit, not the raw exact-stop handle.
          delete next[opts.ptyId]
          return {
            suppressedPtyExitIds: next,
            sleepingAgentSessionsByPaneKey: replaceRecordEntries(
              s.sleepingAgentSessionsByPaneKey,
              sleepingRecordKeys.map((key) => [key, replacedSleepingRecords[key] ?? null] as const)
            )
          }
        })
      }
      set((s) => ({
        suppressedPtyExitIds: { ...s.suppressedPtyExitIds, [opts.ptyId]: true },
        sleepingAgentSessionsByPaneKey: replaceRecordEntries(
          s.sleepingAgentSessionsByPaneKey,
          Object.entries(sleepingAgentSessionRecords)
        )
      }))
      const stopsOnServer = expectedRuntimePtyIds.length > 0
      let handlers: PtyDataHandlerShutdownSnapshot[] = []
      try {
        if (stopsOnServer) {
          await stopOnServer(worktreeId, teardownOwner.runtimeEnvironmentId, expectedRuntimePtyIds)
        } else if (!isRemoteRuntimePtyId(opts.ptyId)) {
          handlers = await killLocalPty(opts.ptyId)
        }
      } catch (err) {
        rollbackTargetShutdownState()
        throw err
      }
      if (stopsOnServer) {
        handlers = unregisterPtyDataHandlers([opts.ptyId])
      }
      for (const handler of handlers) {
        handler.commit()
      }
      // Main records the sleep this window decided, once the stop settled.
      recordPaneSleepThroughLayoutOwner(get(), worktreeId, sleepingAgentSessionRecords)

      settleAttentionRemovedBy(set, get, () => set((s) => stateAfterPaneSleep(s, worktreeId, opts)))
      get().dropHibernatedAgentStatusPane(worktreeId, opts.paneKey)
      terminalInputActivityStoreFor({ getState: get }).delete(opts.paneKey)
    }
  }
}
