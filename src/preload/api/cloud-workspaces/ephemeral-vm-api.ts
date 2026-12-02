import type { OrcaHooks } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { PublicKnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { EphemeralVmRecipeDoctorResult } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import type { EphemeralVmRecipeResultWarning } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostics'
import type {
  EphemeralVmCleanupOwner,
  EphemeralVmProvisionedRuntimeRecord,
  EphemeralVmRuntimeRecord,
  EphemeralVmWorkspaceDeletion,
  EphemeralVmWorkspaceLifecycleResult
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import type { EphemeralVmFailure } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import type { PendingVmCheckout } from '../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'
import type { OpenShellAccessRequestList } from '../../../shared/remote-runtime/openshell/openshell-access-requests'
import type { OpenShellSetupStatus } from '../../../shared/remote-runtime/openshell/openshell-setup-status'

export type EphemeralVmApi = {
  listRecipes: (args: { repoId: string }) => Promise<{
    status: 'ok' | 'error'
    repoPath: string | null
    recipes: OrcaHooks['environmentRecipes']
    diagnostics: NonNullable<OrcaHooks['environmentRecipeDiagnostics']>
    message?: string
    messageCode?: string
    messageParams?: Record<string, string | number>
  }>
  listRecipeCatalog: () => Promise<
    {
      repoId: string
      repoName: string
      repoPath: string
      recipes: NonNullable<OrcaHooks['environmentRecipes']>
      diagnostics: NonNullable<OrcaHooks['environmentRecipeDiagnostics']>
    }[]
  >
  /** Credential-like variable names (never values) recipe scripts would inherit from Orca. */
  listCredentialEnvNames: () => Promise<string[]>
  doctor: (args: { repoId: string; recipeId: string }) => Promise<EphemeralVmRecipeDoctorResult>
  provision: (args: {
    repoId: string
    recipeId: string
    workspaceName?: string
    projectId?: string
    workspaceId?: string
    branch?: string
    ref?: string
    provisionId?: string
    approvedRecipeHash?: string
  }) => Promise<
    | {
        ok: true
        connectionType: 'orca-server'
        runtime: EphemeralVmProvisionedRuntimeRecord
        environment: PublicKnownRuntimeEnvironment
        stderr: string
        warnings: EphemeralVmRecipeResultWarning[]
      }
    | {
        ok: true
        connectionType: 'ssh'
        runtime: EphemeralVmProvisionedRuntimeRecord
        sshTargetId: string
        /** The managed Orca server the host runs; its workspace lives there. */
        environmentId?: string
        expectedRefHead?: string
        stderr: string
        warnings: EphemeralVmRecipeResultWarning[]
      }
    | ({ ok: false; stderr: string; stdout: string } & EphemeralVmFailure)
  >
  cancelProvision: (args: { provisionId: string }) => Promise<{ cancelled: boolean }>
  onProvisionEvent: (
    callback: (event: { provisionId: string; stream: 'stdout' | 'stderr'; chunk: string }) => void
  ) => () => void
  listRuntimes: (workspaceId?: string) => Promise<EphemeralVmRuntimeRecord[]>
  attachWorkspace: (args: {
    runtimeId: string
    workspaceId: string
  }) => Promise<EphemeralVmRuntimeRecord>
  resumeWorkspace: (args: { workspaceId: string }) => Promise<EphemeralVmWorkspaceLifecycleResult>
  /** Suspends the workspace's VM without closing panels; sleep closes them first. */
  suspendWorkspace: (args: { workspaceId: string }) => Promise<EphemeralVmWorkspaceLifecycleResult>
  /** Fires after any runtime record write; re-list to read the new lifecycle status. */
  onRuntimesChanged: (callback: () => void) => () => void
  /** Destroys the VM; after a workspace `deletion`, only once the VM is proven empty. */
  cleanup: (args: {
    runtimeId: string
    owner?: EphemeralVmCleanupOwner
    deletion?: EphemeralVmWorkspaceDeletion
  }) => Promise<EphemeralVmRuntimeRecord>
  stopCleanup: (args: { runtimeId: string }) => Promise<EphemeralVmRuntimeRecord>
  /** Drops an interrupted write-ahead record that never received a recipe result. */
  forgetRuntime: (args: { runtimeId: string }) => Promise<void>
  getCleanupCommand: (args: { runtimeId: string }) => Promise<{
    runtimeId: string
    command: string | null
    payloadJson: string
    cleanupDisabled: boolean
    message?: string
  }>
  /** This window's VM checkouts whose creates have not adopted them yet; replaces its last set. */
  publishPendingCheckouts: (checkouts: PendingVmCheckout[]) => void
  listPendingCheckouts: () => Promise<PendingVmCheckout[]>
  /** Every window's pending VM checkouts, whenever any window's set changes. */
  onPendingCheckoutsChanged: (callback: (checkouts: PendingVmCheckout[]) => void) => () => void
  /** Network rules OpenShell drafted for blocked connections in Orca's running sandboxes. */
  listOpenShellAccessRequests: () => Promise<OpenShellAccessRequestList>
  decideOpenShellAccessRequest: (args: {
    runtimeId: string
    chunkId: string
    decision: 'approve' | 'reject'
    reason?: string
  }) => Promise<{ ok: true } | { ok: false; error: string }>
  /** CLI, gateways and connection state for the OpenShell settings; `gateway` empty = active. */
  checkOpenShellSetup: (args: { gateway: string }) => Promise<OpenShellSetupStatus>
}
