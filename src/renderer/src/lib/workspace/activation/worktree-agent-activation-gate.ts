import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import { useAppStore } from '@/store/index'
import type { PtyListedSession } from '../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import {
  PTY_SESSION_ID_SEPARATOR,
  windowsDriveSeparatorKey
} from '../../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import {
  movedPtyWorkspace,
  workspaceOfPtyId
} from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import { listActivationPtySessions } from './worktree-activation-pty-inventory'
import { resumeSleepingAgentSessionsForWorktree } from '../../agent-session/resume/resume-sleeping-agent-session'
import { requestInPlaceResumeMounts } from '../../agent-session/resume/preserved-pane-resume-mounts'
import type { ResumeSleepingAgentSessionsOptions } from '../../agent-session/resume/sleeping-agent-session-launch'
import { getProviderSessionClaimKey } from '../../../../../shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import {
  adoptLiveWorkspacePtySurfaces,
  type LiveSurfaceAdoptionStore
} from './worktree-agent-live-surface-adoption'

import {
  type LiveTerminalSurfaceOwnerIndex,
  readWorktreeLiveTerminalSurfaceOwners
} from '../ownership/worktree-live-terminal-surface-owners'
import { isStructuredAgentSyntheticSleepingRecord } from '../../agent-session/resume/structured-agent-synthetic-sleeping-record'
import {
  readWorktreeStructuredActivationInventory,
  type StructuredActivationInventory
} from './worktree-agent-structured-inventory'

type ActivationStore = LiveSurfaceAdoptionStore &
  Pick<
    ReturnType<typeof useAppStore.getState>,
    'sleepingAgentSessionsByPaneKey' | 'unifiedTabsByWorktree'
  >

type ActivationGateDeps = {
  getState: () => ActivationStore
  awaitReady?: () => Promise<boolean>
  listSessions: () => Promise<PtyListedSession[]>
  /** Host-recorded PTY→surface ownership; null when the host could not answer. */
  listSurfaceOwners: (worktreeId: string) => Promise<LiveTerminalSurfaceOwnerIndex | null>
  hasStructuredSession?: (worktreeId: string) => Promise<boolean | StructuredActivationInventory>
  resume: (worktreeId: string, options?: ResumeSleepingAgentSessionsOptions) => number
  /** Mounts preserved panes whose PTYs the inventory just proved exited, so they resume in place; returns how many it targeted. */
  mountInPlaceResumes?: (worktreeId: string, hostClaimedKeys: ReadonlySet<string>) => number
}

export type WorktreeAgentActivationOutcome =
  | 'adopted'
  | 'structured'
  | 'resumed'
  | 'empty'
  | 'blocked'

const inFlightByWorktreeId = new Map<string, Promise<WorktreeAgentActivationOutcome>>()
const WORKSPACE_SESSION_READY_TIMEOUT_MS = 30_000

export function waitForWorkspaceSessionReady(): Promise<boolean> {
  const isReady = () => {
    const state = useAppStore.getState()
    return state.workspaceSessionReady && state.terminalStartupRestorationReady
  }
  if (isReady()) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | null = null
    const settle = (ready: boolean) => {
      clearTimeout(timeout)
      unsubscribe?.()
      resolve(ready)
    }
    const timeout = setTimeout(() => settle(isReady()), WORKSPACE_SESSION_READY_TIMEOUT_MS)
    unsubscribe = useAppStore.subscribe((state) => {
      if (state.workspaceSessionReady && state.terminalStartupRestorationReady) {
        settle(true)
      }
    })
    if (isReady()) {
      settle(true)
    }
  })
}

export function workspaceHasSleepingAgentSessions(
  state: Pick<ReturnType<typeof useAppStore.getState>, 'sleepingAgentSessionsByPaneKey'>,
  worktreeId: string
): boolean {
  return sleepingAgentRecordIndex
    .entries(state.sleepingAgentSessionsByPaneKey, worktreeId)
    .map(([, record]) => record)
    .some((record) => record.worktreeId === worktreeId)
}

function hasStructuredSession(store: ActivationStore, worktreeId: string): boolean {
  return (store.unifiedTabsByWorktree[worktreeId] ?? []).some(
    (tab) => tab.contentType === 'agent-session'
  )
}

function sessionBelongsToWorkspace(sessionId: string, worktreeId: string): boolean {
  const mintedFor = workspaceOfPtyId(sessionId)
  if (
    mintedFor !== null &&
    windowsDriveSeparatorKey(mintedFor) === windowsDriveSeparatorKey(worktreeId)
  ) {
    return true
  }
  const scope = parseWorkspaceKey(worktreeId)
  return (
    scope?.type === 'folder' &&
    !movedPtyWorkspace(sessionId) &&
    sessionId.startsWith(`${worktreeId}${PTY_SESSION_ID_SEPARATOR}`) &&
    sessionId.length > worktreeId.length + PTY_SESSION_ID_SEPARATOR.length
  )
}

function liveSleepingAgentClaims(
  store: ActivationStore,
  worktreeId: string,
  liveSessions: readonly PtyListedSession[],
  structuredInventory: StructuredActivationInventory | null
): { keys: Set<string>; claimedPtyIds: Set<string> } {
  const keys = new Set<string>()
  const claimedPtyIds = new Set<string>()
  const livePtyIds = new Set(liveSessions.map((session) => session.id))
  // PTYs may be re-keyed (#21235) or spawned by peers; the agent still reports its original spawn pane key.
  const livePtyIdBySpawnPaneKey = new Map(
    liveSessions.flatMap((session) =>
      session.paneKey ? [[session.paneKey, session.id] as const] : []
    )
  )
  for (const record of sleepingAgentRecordIndex
    .entries(store.sleepingAgentSessionsByPaneKey, worktreeId)
    .map(([, record]) => record)) {
    if (record.worktreeId !== worktreeId) {
      continue
    }
    const stable = parsePaneKey(record.paneKey)
    const tabId = record.tabId ?? stable?.tabId
    const layoutPtyId = stable
      ? store.terminalLayoutsByTabId[stable.tabId]?.ptyIdsByLeafId?.[stable.leafId]
      : undefined
    const tabPtyIds = tabId ? store.ptyIdsByTabId[tabId] : undefined
    const structuredOwner =
      stable && isStructuredAgentSyntheticSleepingRecord(record)
        ? structuredInventory?.ownerBySessionId.get(record.providerSession.id)
        : undefined
    if (structuredOwner?.owner === 'native') {
      keys.add(getProviderSessionClaimKey(record))
      continue
    }
    const persistedPtyId = layoutPtyId ?? (tabPtyIds?.length === 1 ? tabPtyIds[0] : undefined)
    const livePtyId =
      persistedPtyId && livePtyIds.has(persistedPtyId)
        ? persistedPtyId
        : livePtyIdBySpawnPaneKey.get(record.paneKey)
    if (livePtyId) {
      claimedPtyIds.add(livePtyId)
      keys.add(getProviderSessionClaimKey(record))
    }
  }
  return { keys, claimedPtyIds }
}

export async function runWorktreeAgentActivationGate(
  worktreeId: string,
  deps: ActivationGateDeps
): Promise<WorktreeAgentActivationOutcome> {
  try {
    if (deps.awaitReady && !(await deps.awaitReady())) {
      return 'blocked'
    }
  } catch {
    return 'blocked'
  }
  let structured = false
  let structuredInventory: StructuredActivationInventory | null = null
  try {
    const reportedStructuredSession = await deps.hasStructuredSession?.(worktreeId)
    if (
      typeof reportedStructuredSession === 'object' &&
      reportedStructuredSession.snapshot.initialSurfaceLaunch
    ) {
      return 'blocked'
    }
    structuredInventory =
      typeof reportedStructuredSession === 'object' ? reportedStructuredSession : null
    structured = Boolean(
      hasStructuredSession(deps.getState(), worktreeId) || reportedStructuredSession
    )
  } catch {
    return 'blocked'
  }

  const structuredTabs = structuredInventory?.snapshot.tabs.filter(
    (tab) => tab.type === 'agent-session'
  )
  if (structuredTabs?.some((tab) => !structuredInventory?.ownerBySessionId.has(tab.sessionId))) {
    return 'blocked'
  }
  if (
    structured &&
    !structuredInventory &&
    workspaceHasSleepingAgentSessions(deps.getState(), worktreeId)
  ) {
    return 'blocked'
  }

  let sessions: PtyListedSession[]
  try {
    sessions = await deps.listSessions()
  } catch {
    // Inventory uncertainty cannot authorize a second writer.
    return 'blocked'
  }

  // Union relay worktreeId and minted-prefix evidence: host ORCA_WORKTREE_ID can be foreign, and preferring it would omit live sessions then fork writers.
  const liveWorkspaceSessions = sessions.filter(
    (session) =>
      (session.worktreeId !== undefined && worktreeIdsEqual(session.worktreeId, worktreeId)) ||
      sessionBelongsToWorkspace(session.id, worktreeId)
  )
  // Killing sessions may be user-closed panes; never resurrect surfaces, but still count their live work.
  const adoptablePtyIds = liveWorkspaceSessions
    .filter((session) => session.exiting !== true)
    .map((session) => session.id)
  let liveSurfaceAdopted = false
  if (adoptablePtyIds.length > 0) {
    // Unreadable census neither adopts nor mints; report empty so caller can provide a usable surface, not adopted-with-nothing (STA-5701).
    const adoption = await adoptLiveWorkspacePtySurfaces(
      deps.getState,
      worktreeId,
      adoptablePtyIds,
      deps.listSurfaceOwners
    )
    liveSurfaceAdopted = adoption.surfaced
    // A live agent the user can no longer see has to be diagnosable from the console.
    if (adoption.declinedPtyIds.length > 0) {
      console.warn('[worktree-activation] live PTYs left without a surface', {
        worktreeId,
        declinedPtyIds: adoption.declinedPtyIds
      })
    }
    if (liveSurfaceAdopted && !workspaceHasSleepingAgentSessions(deps.getState(), worktreeId)) {
      return 'adopted'
    }
  }

  if (structured && !workspaceHasSleepingAgentSessions(deps.getState(), worktreeId)) {
    return 'structured'
  }
  const store = deps.getState()
  const claims = liveSleepingAgentClaims(
    store,
    worktreeId,
    liveWorkspaceSessions,
    structuredInventory
  )
  const hasUnclaimedRecovery = sleepingAgentRecordIndex
    .entries(store.sleepingAgentSessionsByPaneKey, worktreeId)
    .map(([, record]) => record)
    .some(
      (record) =>
        record.worktreeId === worktreeId && !claims.keys.has(getProviderSessionClaimKey(record))
    )
  // A surfaced PTY without a conversation claim may still own the sleeping session.
  if (
    hasUnclaimedRecovery &&
    liveWorkspaceSessions.some(
      (session) => session.agentOwnership !== 'absent' && !claims.claimedPtyIds.has(session.id)
    )
  ) {
    return 'blocked'
  }
  // Inventory proved these PTYs exited (STA-3859): resume each in its pane, not a new tab (#36623).
  const mountedInPlace = deps.mountInPlaceResumes?.(worktreeId, claims.keys) ?? 0
  const launched = deps.resume(worktreeId, { skipClaimKeys: claims.keys })
  // Empty directs caller to seed, not a claim the host has nothing; caller rechecks its own guards.
  return launched > 0 || mountedInPlace > 0
    ? 'resumed'
    : liveSurfaceAdopted
      ? 'adopted'
      : structured
        ? 'structured'
        : 'empty'
}

export function gateWorktreeAgentActivation(
  worktreeId: string,
  resumeOptions?: ResumeSleepingAgentSessionsOptions
): Promise<WorktreeAgentActivationOutcome> {
  const existing = inFlightByWorktreeId.get(worktreeId)
  if (existing) {
    return existing
  }
  const resume = (id: string, options?: ResumeSleepingAgentSessionsOptions): number => {
    if (!resumeOptions) {
      return resumeSleepingAgentSessionsForWorktree(id, options)
    }
    const skipClaimKeys = new Set([
      ...(resumeOptions.skipClaimKeys ?? []),
      ...(options?.skipClaimKeys ?? [])
    ])
    return resumeSleepingAgentSessionsForWorktree(id, { ...resumeOptions, skipClaimKeys })
  }
  const gate = runWorktreeAgentActivationGate(worktreeId, {
    getState: () => useAppStore.getState(),
    awaitReady: waitForWorkspaceSessionReady,
    listSessions: () =>
      typeof window === 'undefined'
        ? Promise.resolve([])
        : listActivationPtySessions(useAppStore.getState(), worktreeId),
    listSurfaceOwners: readWorktreeLiveTerminalSurfaceOwners,
    hasStructuredSession: readWorktreeStructuredActivationInventory,
    mountInPlaceResumes: requestInPlaceResumeMounts,
    resume
  }).finally(() => {
    if (inFlightByWorktreeId.get(worktreeId) === gate) {
      inFlightByWorktreeId.delete(worktreeId)
    }
  })
  inFlightByWorktreeId.set(worktreeId, gate)
  return gate
}
