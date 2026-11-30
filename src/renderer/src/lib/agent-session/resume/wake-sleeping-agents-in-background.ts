import { waitForAgentPaneSleep } from '@/store/terminals/agent-pane-sleep-in-flight'
import {
  dispatchHibernatedAgentWake,
  hasHibernatedAgentWakeOwner
} from './hibernated-agent-wake-owners'
import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/workspace-mounting/background-terminal-worktree-mount'
import { useAppStore } from '@/store/index'
import {
  isLocalAgentResumeNote,
  isWorkspaceSleepRecord,
  targetedWakeResumesRecord
} from '../../../../../shared/workspace/lifecycle/workspace-sleep'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { resumeSleepingAgentSessionsForWorktree } from './resume-sleeping-agent-session'
import { getSleepingRecordTabId } from './sleeping-agent-wake-requests'
import { resolveActivationPtyListScope } from '../../workspace/activation/worktree-activation-pty-inventory'
import { gateWorktreeAgentActivation } from '../../workspace/activation/worktree-agent-activation-gate'
import { getProviderSessionClaimKey } from '../../../../../shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import {
  activationTreatsNoteAsFinished,
  isStrandedWorkspaceSleepRecord,
  recordPaneIsOwnedByPreservedPane
} from './sleeping-agent-pane-ownership'
import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'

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
  const pendingPanes = new Map<() => void, () => void>()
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
    for (const resume of pendingPanes.keys()) {
      resume()
    }
    pendingPanes.clear()
    for (const worktreeId of worktreeIds) {
      wake(worktreeId)
    }
  }

  return {
    request(worktreeId, paneKey, prepareOnly): void | Promise<boolean> {
      if (paneKey && !disposed) {
        return new Promise<boolean>((resolve, reject) => {
          const resume = () =>
            void wakeSleepingPaneInBackground(worktreeId, paneKey, prepareOnly).then(
              resolve,
              reject
            )
          if (isWorkspaceSessionReady()) {
            resume()
          } else {
            pendingPanes.set(resume, () => resolve(false))
            unsubscribeReadiness ??= subscribeToStore(flushWhenReady)
          }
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
      for (const cancel of pendingPanes.values()) {
        cancel()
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

function getCanonicalPassiveWakeRecords(
  records: readonly SleepingAgentSessionRecord[],
  alreadyClaimed: ReadonlySet<string>
): SleepingAgentSessionRecord[] {
  const activeClaimKeys = new Set(
    records
      .filter((record) => !activationTreatsNoteAsFinished(record))
      .map(getProviderSessionClaimKey)
  )
  const recordsByClaim = new Map<string, SleepingAgentSessionRecord[]>()
  for (const record of records) {
    if (!activationTreatsNoteAsFinished(record)) {
      continue
    }
    const claimKey = getProviderSessionClaimKey(record)
    if (alreadyClaimed.has(claimKey) || activeClaimKeys.has(claimKey)) {
      continue
    }
    const grouped = recordsByClaim.get(claimKey) ?? []
    grouped.push(record)
    recordsByClaim.set(claimKey, grouped)
  }

  const canonicalRecords: SleepingAgentSessionRecord[] = []
  const duplicatePaneKeys: string[] = []
  const state = useAppStore.getState()
  for (const grouped of recordsByClaim.values()) {
    const ordered = grouped
      .slice()
      .sort((a, b) => a.capturedAt - b.capturedAt || a.updatedAt - b.updatedAt)
    const liveTabIds = new Set(
      (state.tabsByWorktree[grouped[0]?.worktreeId ?? ''] ?? []).map((tab) => tab.id)
    )
    const canonical =
      ordered.find((record) => recordPaneIsOwnedByPreservedPane(record, state)) ??
      ordered.find((record) => {
        const tabId = getSleepingRecordTabId(record)
        return tabId !== null && liveTabIds.has(tabId)
      }) ??
      ordered.find((record) => getSleepingRecordTabId(record) !== null) ??
      ordered[0]
    if (!canonical) {
      continue
    }
    canonicalRecords.push(canonical)
    for (const duplicate of grouped) {
      if (duplicate !== canonical) {
        // Canonicalize provider sessions before cold panes mount after event claims expire, preventing duplicate resumes.
        duplicatePaneKeys.push(duplicate.paneKey)
      }
    }
  }
  state.clearSleepingAgentSessionsByPaneKey(duplicatePaneKeys)
  return canonicalRecords
}

/** Wake mobile-visible sleepers without desktop navigation: wake mounted hibernated panes and collect claims; target-mount unmounted passive hibernation tabs; resume other records without navigation, skipping claims; mount those activate:false resume tabs so startup reaches PTYs. Skip restoreOnTabOpenOnly records to preserve explicit sleep. PTYs republish automatically, so await no spawn. */
export function wakeSleepingAgentsForWorktreeInBackground(
  worktreeId: string,
  paneKey?: string
): void {
  if (paneKey) {
    wakeTargetedPane(worktreeId, paneKey)
    return
  }
  const records = useAppStore.getState().sleepingAgentSessionsByPaneKey
  const sleptRecords = sleepingAgentRecordIndex
    .entries(records, worktreeId)
    .map(([, record]) => record)
  // No sleepers means no mounting: phone browsing must not accumulate desktop workspaces/PTYS.
  if (sleptRecords.length === 0) {
    return
  }

  // Why all records: a workspace sleep's still-mounted panes wake here too, through main's resume.
  const wokenClaimKeys = new Set<string>()
  dispatchHibernatedAgentWake({ worktreeId, wokenClaimKeys })
  // Why: main resumes a workspace sleep's placed records; the steps below are the window's own hibernation and stranded sleeps.
  const state = useAppStore.getState()
  const worktreeRecords = sleptRecords.filter(
    (record) => !isWorkspaceSleepRecord(record) || isStrandedWorkspaceSleepRecord(record, state)
  )
  if (worktreeRecords.length === 0) {
    return
  }
  // Only passive completed-hibernation records need fresh-connect mounting; nonpassive recovery creates/mounts new tabs later.
  const passiveTabIds = new Set<string>()
  let hasUntargetablePassiveRecord = false
  // Phone workspace opens must preserve explicit sleep until each tab opens (#11598). Filter before canonicalization so lazy records cannot steal/delete active hibernation claims.
  const backgroundWakeRecords = worktreeRecords.filter(
    (record) => record.restoreOnTabOpenOnly !== true
  )
  for (const record of getCanonicalPassiveWakeRecords(backgroundWakeRecords, wokenClaimKeys)) {
    const tabId = getSleepingRecordTabId(record)
    if (tabId) {
      passiveTabIds.add(tabId)
    } else {
      hasUntargetablePassiveRecord = true
    }
  }
  if (passiveTabIds.size > 0 || hasUntargetablePassiveRecord) {
    // If tab identity is unresolved, mount the whole workspace rather than strand recovery.
    dispatchBackgroundMount(
      worktreeId,
      hasUntargetablePassiveRecord ? undefined : [...passiveTabIds]
    )
  }
  const resumeOptions = {
    suppressNavigation: true,
    skipClaimKeys: wokenClaimKeys,
    // Mirror-deferred sweeps replay after this call; request each tab’s mount instead of collecting one early batch.
    onSessionLaunched: (tabId: string) => dispatchBackgroundMount(worktreeId, [tabId])
  }
  // Inactive panes look unowned locally even with live host PTYs; require host inventory to prove exit (STA-3859). Paired runtimes instead retain per-pane mirror parking.
  if (resolveActivationPtyListScope(useAppStore.getState(), worktreeId)) {
    void gateWorktreeAgentActivation(worktreeId, resumeOptions)
    return
  }
  resumeSleepingAgentSessionsForWorktree(worktreeId, resumeOptions)
}

/** A wake aimed at one pane, which reads its one record rather than the workspace's. True when
 *  something will resume it: its mounted pane did, or its unmounted tab will on mount. */
function wakeTargetedPane(worktreeId: string, paneKey: string): boolean {
  const record = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]
  const tabId = record?.worktreeId === worktreeId ? getSleepingRecordTabId(record) : null
  if (!record || !tabId) {
    return false
  }
  const wokenClaimKeys = new Set<string>()
  dispatchHibernatedAgentWake({ worktreeId, wokenClaimKeys, paneKey })
  if (wokenClaimKeys.size > 0) {
    return true
  }
  // A mounted tab that could not resume the pane gets no mount to confirm the wake, so the sender
  // is told to open the tab rather than wait; the request still stands for its own connect.
  const mounted = hasHibernatedAgentWakeOwner(tabId)
  dispatchBackgroundMount(worktreeId, [tabId], paneKey)
  return !mounted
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
  // The pane's own connect still reattaches instead when its host has the session.
  if (!record || record.worktreeId !== worktreeId || !targetedWakeResumesRecord(record)) {
    return false
  }
  // A lost agent's note waits like its tab would: for a slept workspace to wake, and for a host
  // whose liveness is unknown to answer; the sender is told to open the tab instead.
  const tabId = getSleepingRecordTabId(record)
  if (
    isLocalAgentResumeNote(record) &&
    (hasWorktreeSleepIntent(worktreeId) ||
      (tabId !== null && useAppStore.getState().unverifiedPtyLossTabIds[tabId] === true))
  ) {
    return false
  }
  return wakeTargetedPane(worktreeId, paneKey)
}
