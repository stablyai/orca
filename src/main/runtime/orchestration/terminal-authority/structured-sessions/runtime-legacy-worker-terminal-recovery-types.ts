import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { LegacyWorkerTerminalRecoveryPlan } from '../release/orchestration-legacy-worker-terminal-recovery'
import type { WorkerTerminalHostInventory } from '../release/worker-terminal-process-liveness'
import type { PtyControllerInventory } from '../../../terminal/lifecycle/runtime-pty-controller-contract'
import type { ResolvedWorktree } from '../../../workspaces/catalog/runtime-worktree-path-identity'

export type LegacyWorkerTerminalRecoveryResult = {
  adoptedDispatchIds: string[]
  exitedDispatchIds: string[]
  deferredDispatchIds: string[]
}

export type LegacyWorkerRecoveryOptions = {
  connectionId?: string
  materializeRenderer?: boolean
  /** Internal timer pass; retry only assignments that remain unresolved. */
  retry?: true
  dispatchIds?: readonly string[]
}

export type LegacyWorkerRecoveryCandidate = LegacyWorkerTerminalRecoveryPlan['candidates'][number]

export type LegacyWorkerRecoveryResolution = {
  candidate: LegacyWorkerRecoveryCandidate
  resolution: 'adopted' | 'exited'
  hostId?: ExecutionHostId
}

export type TerminalWorkspaceLaunchScope = {
  id: string
  path: string
  /** Local worktree default from `orca.yaml`; absent leaves `path` as the start directory. */
  defaultStartCwd?: string
  connectionId: string | null
  repo: Repo | null
  folderWorkspace: FolderWorkspace | null
}

export type LegacyWorkerRecoveryWorkspace = {
  scope: TerminalWorkspaceLaunchScope
  resolved: ResolvedWorktree
}

export type LegacyWorkerRecoveryPorts = {
  /** Null skips loading the recovery pass: without a database it has nothing to recover or release. */
  getExistingOrchestrationDb?: () => unknown
  preparePlan: (dispatchIds?: readonly string[]) => LegacyWorkerTerminalRecoveryPlan
  resolveWorkspace: (
    candidate: LegacyWorkerRecoveryCandidate
  ) => Promise<LegacyWorkerRecoveryWorkspace>
  refreshInventory: (
    worktrees: ResolvedWorktree[],
    connectionId: string | null
  ) => Promise<PtyControllerInventory | null>
  /** Serializes the pre-adoption liveness probe and the adoption itself against other terminal mutations. */
  runMutation: <T>(worktreeId: string, operation: () => Promise<T>) => Promise<T>
  getActivation: (worktreeId: string) => { activeTabId?: string; activeGroupId?: string }
  hasExactPersistedSurface: (candidate: LegacyWorkerRecoveryCandidate) => boolean
  hasExactSurface: (candidate: LegacyWorkerRecoveryCandidate) => boolean
  adopt: (
    candidate: LegacyWorkerRecoveryCandidate,
    workspace: TerminalWorkspaceLaunchScope,
    inventory: PtyControllerInventory,
    activation: { activeTabId?: string; activeGroupId?: string }
  ) => Promise<void>
  getRendererEpoch: () => number
  reveal: (candidate: LegacyWorkerRecoveryCandidate) => Promise<boolean | null>
  onPtyExit: (candidate: LegacyWorkerRecoveryCandidate) => void
  persist: (resolutions: readonly LegacyWorkerRecoveryResolution[]) => Promise<ReadonlySet<string>>
  rollback: (candidate: LegacyWorkerRecoveryCandidate) => void
  reconcileMissing: (candidate: LegacyWorkerRecoveryCandidate) => boolean
  /** Keeps a lost worker's Dispatch for its one restart resume; false leaves today's outcome. */
  holdForRestartResume?: (candidate: LegacyWorkerRecoveryCandidate) => boolean
  isResuming?: (dispatchId: string) => boolean
  notifyResolution: (
    candidate: LegacyWorkerRecoveryCandidate,
    resolution: 'adopted' | 'exited'
  ) => void
  canRecoverPersistentLocalPtys: () => boolean
  /** Null while a daemon that can't be listed may still run local terminals. */
  listLocalForExitProof: () => Promise<WorkerTerminalHostInventory | null>
  /** Proof that needs no listing, for a local terminal the listing can't vouch for. */
  isLocalExitProven: (processIncarnation: string) => Promise<boolean>
  isTerminalProvenAbsent?: (candidate: LegacyWorkerRecoveryCandidate) => Promise<boolean>
  hasRequestedReleases: () => boolean
  reconcileRequestedReleases: () => Promise<unknown>
  reconcile: (options: LegacyWorkerRecoveryOptions) => Promise<LegacyWorkerTerminalRecoveryResult>
  updateRetry: (
    plan: LegacyWorkerTerminalRecoveryPlan,
    deferredDispatchIds: ReadonlySet<string>,
    options: LegacyWorkerRecoveryOptions
  ) => void
}
