import type { ActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import type {
  ActivityMirrorFrame,
  ActivityMirrorRequest,
  ActivityMirrorUpdate
} from '#shared/window-ownership/activity-window-mirror'

export type ActivityWindowApi = {
  open: () => Promise<void>
  onAgentOpened: (callback: (target: ActivityAgentTarget) => void) => () => void
  consumePendingAgentOpen: () => Promise<ActivityAgentTarget | null>
  mirrorRequest: () => Promise<ActivityMirrorRequest | null>
  publishMirror: (update: ActivityMirrorUpdate) => Promise<void>
  onMirrorRequest: (callback: (request: ActivityMirrorRequest) => void) => () => void
  onMirrorStop: (callback: () => void) => () => void
}

export type ActivityWindowViewApi = {
  openAgent: (target: ActivityAgentTarget) => Promise<boolean>
  receiveMirror: () => Promise<void>
  onMirrorFrame: (callback: (frame: ActivityMirrorFrame) => void) => () => void
  onWindowGone: (callback: (windowKey: string) => void) => () => void
}
