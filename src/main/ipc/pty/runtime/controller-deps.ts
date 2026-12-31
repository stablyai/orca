import type { PtyRendererDelivery } from '../../../runtime/terminal/pty/pty-host-bindings'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { TerminalStartupCwdMissingDirFallback } from '#shared/shell/launch/terminal-startup-cwd'
import type {
  CodexHomePtySpawnedLifecycleArgs,
  GetSelectedCodexHomePath,
  PrepareClaudeAuth,
  PrepareCodexSessionResume
} from '../../../pty/host-env/types'

import type { AdoptStablePaneArgs, AdoptStablePaneResult } from '../spawn/spawn-types'
import type { finishPtyShutdown } from '../provider/liveness'
import type { ResolvedPtyHost } from '../../../providers/pty/registry'
import type { PtyStartAdmission } from '../../../pty/host-env/spawn-cwd'
import type { PtySpawnCodexResumeDeps } from '../spawn/spawn-host-env-types'

export type PtyRuntimeControllerDeps = PtySpawnCodexResumeDeps & {
  runtime?: OrcaRuntimeService
  store?: Store
  adoptStablePane: (args: AdoptStablePaneArgs) => Promise<AdoptStablePaneResult | null>
  getLocalPtyStartupPromise: (hostId?: ResolvedPtyHost) => Promise<void> | undefined
  getLocalPtyProviderStartupPromise: (hostId?: ResolvedPtyHost) => Promise<void> | undefined
  assertWorkspaceAcceptsNewPty: (
    worktreeId: string | undefined,
    sessionId?: string,
    cwd?: string,
    passiveWslRestore?: boolean,
    connectionId?: string | null
  ) => Promise<PtyStartAdmission> | void
  resolvePtySpawnStartupCwd: (
    worktreeId: string | undefined,
    cwd: string | undefined,
    missingDirFallback?: TerminalStartupCwdMissingDirFallback,
    connectionId?: string | null
  ) => string | undefined
  requestSerializedBuffer: (
    ptyId: string,
    opts?: { scrollbackRows?: number }
  ) => Promise<{
    data: string
    cols: number
    rows: number
    seq?: number
    lastTitle?: string
    kittyKeyboardFlags?: number
  } | null>
  shutdownProviderAndDetectExit: (
    provider: IPtyProvider,
    id: string,
    opts: { immediate?: boolean; keepHistory?: boolean; deadlineMs?: number }
  ) => Promise<boolean>
  rememberSyntheticKillExit: (id: string, incarnationId?: string) => void
  rememberRetiredRejectedPty: (id: string) => void
  sendPtyExitToRenderer: (payload: { id: string; code: number; incarnationId?: string }) => void
  sendPtySpawnedToRenderer: (id: string) => void
  finishPtyShutdown: typeof finishPtyShutdown
  getSettings?: () => GlobalSettings | undefined
  getSelectedCodexHomePath?: GetSelectedCodexHomePath
  prepareClaudeAuth?: PrepareClaudeAuth
  options?: {
    backendInventoryReady?: Promise<void>
    onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void
    prepareCodexSessionResume?: PrepareCodexSessionResume
    onRuntimePtyAttached?: (
      id: string,
      incarnationId: string | undefined,
      provider: IPtyProvider
    ) => void
  }
  trustedTerminalHandleEnv: Set<string>
  retiredRejectedPtyIds: Map<string, NodeJS.Timeout>
  resolvePtyHolderWindow?: (ptyId: string) => PtyRendererDelivery | null
  pendingHeldInputWriteByPty?: Map<string, Promise<void>>
  transitionSpawnHiddenRendererPtyDeliveryState?: (id: string, hidden: boolean) => void
  invalidateHiddenRendererPtyTail?: (id: string) => void
  syncPtyBackgroundedDelivery?: (id: string, caller: string) => void
}
