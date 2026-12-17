import type {
  StructuredSessionOpenDeps,
  StructuredSessionOpenInventoryRecheck,
  StructuredSessionOpenTarget,
  StructuredSessionOpenTab
} from '../../../../../shared/agent-session/view/open-structured-agent-session'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { activateStructuredAgentSessionById } from '../structured-agent-session-tab-activation'
import type {
  StructuredSessionInventoryReadOptions,
  StructuredSessionRevealOutcome
} from './structured-session-restore'

export type StructuredSessionOpenAdapterDeps = {
  activate: typeof activateStructuredAgentSessionById
  locate?: StructuredSessionOpenDeps['locate']
  tabs: (
    target: { sessionId: string; worktreeId: string },
    owner: RuntimeClientTarget
  ) => readonly StructuredSessionOpenTab[]
  refresh: (
    target: StructuredSessionOpenTarget,
    owner: RuntimeClientTarget,
    options: StructuredSessionInventoryReadOptions
  ) => Promise<void>
  reveal: (target: {
    worktreeId: string
    sessionId: string
    target?: RuntimeClientTarget
  }) => Promise<StructuredSessionRevealOutcome | StructuredSessionOpenInventoryRecheck>
  current?: () => boolean
  signal?: AbortSignal
}
