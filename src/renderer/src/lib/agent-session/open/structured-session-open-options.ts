import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { StructuredSessionOpenDeps } from '../../../../../shared/agent-session/view/open-structured-agent-session'
import type { StructuredSessionOpenAdapterDeps } from './open-existing-structured-session'
import type { StructuredSessionOpenFeedback } from './structured-session-open-feedback'

export type StructuredSessionActivationDeps = StructuredSessionOpenAdapterDeps &
  StructuredSessionOpenFeedback

export type DesktopStructuredSessionOpenOptions = {
  target?: RuntimeClientTarget
  pairedServer?: string
  allowPairedRedirect?: boolean
  deps?: StructuredSessionActivationDeps
  locate?: StructuredSessionOpenDeps['locate']
  feedback?: StructuredSessionOpenFeedback
  retry?: 'open' | (() => Promise<unknown>)
  current?: () => boolean
}
