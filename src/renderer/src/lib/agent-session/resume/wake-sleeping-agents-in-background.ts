import { getProviderSessionClaimKey } from '#shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { waitForAgentPaneSleep } from '@/store/terminals/agent-pane-sleep-in-flight'
import { dispatchHibernatedAgentWake } from './hibernated-agent-wake-owners'
import { requestBackgroundTerminalWorktreeMount } from '@/store/terminals/mounting/background-terminal-worktree-mount'
import { useAppStore } from '@/store/index'
import {
  activationTreatsNoteAsFinished,
  isWorkspaceSleepRecord
} from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { resumeSleepingAgentSessionsForWorktree } from './resume-sleeping-agent-session'
import { sweepTreatsAsFinished } from './swept-sleep-record-settlement'
import { getSleepingRecordTabId } from './sleeping-agent-wake-requests'
import { resolveActivationPtyListScope } from '../../workspace/activation/worktree-activation-pty-inventory'
import { gateWorktreeAgentActivation } from '../../workspace/activation/worktree-agent-activation-gate'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import {
  isStrandedWorkspaceSleepRecord,
  recordPaneIsOwnedByPreservedPane
} from './sleeping-agent-pane-ownership'
import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'

type BackgroundSleepingAgentWakeDispatcherOptions = {
  isWorkspaceSessionReady?: () => boolean
  subscribeToStore?: (listener: () => void) => () => void
  wake?: (worktreeId: string) => void
}

/** Buffer main’s one-shot mobile wake until sleeping records hydrate; early listener attachment otherwise drops the only event and leaves frozen panes. */
export function createBackgroundSleepingAgentWakeDispatcher(
  options: BackgroundSleepingAgentWakeDispatcherOptions = {}
): {
  request: (worktreeId: string, paneKey?: string, prepareOnly?: boolean) => void | Promise<boolean>
  dispose: () => void
} {
  const pendingWorktreeIds = new Set<string>()
  const pendingPanes = new Map<string, { resume: () => void; cancel: () => void }>()
  const isWorkspaceSessionReady =
    options.isWorkspaceSessionReady ?? (() => useAppStore.getState().workspaceSessionReady)
  const subscribeToStore =
    options.subscribeToStore ?? ((listener) => useAppStore.subscribe(listener))
  const wake = options.wake ?? wakeSleepingAgentsForWorktreeInBackground
  let unsubscribeReadiness: (() => void) | null = null
  let disposed = false

  const flushWhenReady = (): void => {
    if (disposed || !isWorkspaceSessionReady()) {
      return
    }
    const worktreeIds = [...pendingWorktreeIds]
    pendingWorktreeIds.clear()
    unsubscribeReadiness?.()
    unsubscribeReadiness = null
    const panes = [...pendingPanes.values()]
    pendingPanes.clear()
    for (const entry of panes) {
      entry.resume()
    }
    for (const worktreeId of worktreeIds) {
      wake(worktreeId)
    }
  }

  return {
    request(worktreeId, paneKey, prepareOnly): void | Promise<boolean> {
      if (paneKey && !disposed) {
        if (isWorkspaceSessionReady()) {
          return wakeSleepingPaneInBackground(worktreeId, paneKey, prepareOnly)
        }
        return new Promise<boolean>((resolve, reject) => {
          const key = `${worktreeId}\0${paneKey}\0${prepareOnly ? '1' : '0'}`
          pendingPanes.get(key)?.cancel()
          pendingPanes.set(key, {
            resume: () =>
              void wakeSleepingPaneInBackground(worktreeId, paneKey, prepareOnly).then(
                resolve,
                reject
              ),
            cancel: () => resolve(false)
          })
          unsubscribeReadiness ??= subscribeToStore(flushWhenReady)
        })
      }
      if (disposed || !worktreeId) {
        return
      }
      if (isWorkspaceSessionReady()) {
        wake(worktreeId)
        return
      }
      pendingWorktreeIds.add(worktreeId)
      unsubscribeReadiness ??= subscribeToStore(flushWhenReady)
    },
    dispose() {
      disposed = true
      pendingWorktreeIds.clear()
      for (const entry of pendingPanes.values()) {
        entry.cancel()
      }
      pendingPanes.clear()
      unsubscribeReadiness?.()
      unsubscribeReadiness = null
    }
  }
}

function dispatchBackgroundMount(
  worktreeId: string,
  tabIds: readonly string[] | undefined,
  paneKey?: string
): void {
  requestBackgroundTerminalWorktreeMount({
    worktreeId,
    ...(tabIds ? { tabIds } : {}),
    ...(paneKey ? { wakePaneKey: paneKey } : {})
  })
}

/** Wake one targeted hibernated pane (mounted in place, or single-tab background mount), or resume non-finished/stranded records on workspace open without waking completed hibernated tabs (#55562). */
export function wakeSleepingAgentsForWorktreeInBackground(
  worktreeId: string,
  paneKey?: string
): void | ReturnType<typeof gateWorktreeAgentActivation> {
  const state = useAppStore.getState()
  const records = state.sleepingAgentSessionsByPaneKey
  if (paneKey) {
    const target = records[paneKey]
    if (!target || !worktreeIdsEqual(target.worktreeId, worktreeId)) {
      return
    }
    const targetWorktreeId = target.worktreeId
    const wokenClaimKeys = new Set<string>()
    dispatchHibernatedAgentWake({ worktreeId: targetWorktreeId, wokenClaimKeys, paneKey })
    // A mounted pane resumed itself on the event; mounting is only for a tab that isn't mounted yet.
    if (wokenClaimKeys.size > 0) {
      return
    }
    const tabId = getSleepingRecordTabId(target)
    if (tabId) {
      dispatchBackgroundMount(targetWorktreeId, [tabId], paneKey)
    }
    return
  }
  const sleptRecords = sleepingAgentRecordIndex
    .entries(records, worktreeId)
    .map(([, record]) => record)
  // No sleepers means no mounting: phone browsing must not accumulate desktop workspaces/PTYs.
  if (sleptRecords.length === 0) {
    return
  }
  let worktreeTabIds: Set<string> | undefined
  const getWorktreeTabIds = (): Set<string> =>
    (worktreeTabIds ??= new Set((state.tabsByWorktree[worktreeId] ?? []).map((tab) => tab.id)))
  // Why: main resumes a workspace sleep's placed records; whole-workspace opens keep completed hibernated panes asleep until their own tab opens.
  const placedClaims = new Map<string, string>()
  const requestedRecords = []
  const wokenClaimKeys = new Set<string>()
  let needsSweep = false
  for (const record of sleptRecords) {
    if (
      isWorkspaceSleepRecord(record) &&
      !isStrandedWorkspaceSleepRecord(record, state, getWorktreeTabIds)
    ) {
      placedClaims.set(record.paneKey, getProviderSessionClaimKey(record))
      continue
    }
    if (!sweepTreatsAsFinished(record)) {
      requestedRecords.push(record)
    }
    const finished = activationTreatsNoteAsFinished(record)
    if (!finished && !isWorkspaceSleepRecord(record)) {
      // Mounted reveal-held unfinished panes (quit/live) wake in place; listeners match stable UUIDs or live numeric pane IDs.
      dispatchHibernatedAgentWake({
        worktreeId,
        wokenClaimKeys,
        paneKey: record.paneKey,
        skipDeferredRetry: true
      })
    }
    if (
      !needsSweep &&
      (!finished || !recordPaneIsOwnedByPreservedPane(record, state, getWorktreeTabIds))
    ) {
      needsSweep = true
    }
  }
  if (!needsSweep) {
    return
  }
  const resumeOptions = {
    suppressNavigation: true,
    skipClaimKeys: wokenClaimKeys,
    // Mirror-deferred sweeps replay after this call; request each tab’s mount instead of collecting one early batch.
    onSessionLaunched: (tabId: string) => dispatchBackgroundMount(worktreeId, [tabId])
  }
  // Inactive panes look unowned locally even with live host PTYs; require host inventory to prove exit (STA-3859). Paired runtimes instead retain per-pane mirror parking.
  if (resolveActivationPtyListScope(state, worktreeId)) {
    return gateWorktreeAgentActivation(worktreeId, {
      ...resumeOptions,
      requestedRecords,
      placedClaims
    })
  }
  resumeSleepingAgentSessionsForWorktree(worktreeId, resumeOptions)
}

async function wakeSleepingPaneInBackground(
  worktreeId: string,
  paneKey: string,
  prepareOnly?: boolean
): Promise<boolean> {
  await waitForAgentPaneSleep(paneKey)
  if (prepareOnly) {
    return true
  }
  const record = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]
  if (
    !record ||
    !worktreeIdsEqual(record.worktreeId, worktreeId) ||
    record.origin !== 'worktree-sleep' ||
    isWorkspaceSleepRecord(record)
  ) {
    return false
  }
  wakeSleepingAgentsForWorktreeInBackground(worktreeId, paneKey)
  return true
}
