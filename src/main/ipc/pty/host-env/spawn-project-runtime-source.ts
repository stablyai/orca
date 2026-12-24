import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import type { LaunchScopeRuntimeStore } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type { TerminalWorkspaceLaunchScope } from '../../../runtime/orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

// Window runtime comes from the renderer; host runtime comes from persistence.
export type PtySpawnProjectRuntimeSource =
  | { kind: 'sent'; projectRuntime: ProjectExecutionRuntimeResolution | undefined }
  | {
      kind: 'store'
      store: LaunchScopeRuntimeStore | undefined
      workspace?: TerminalWorkspaceLaunchScope
      connectionId?: string | null
      tabId?: string
    }
