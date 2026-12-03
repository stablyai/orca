import type {
  WindowOwnershipSnapshot,
  WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  PreloadAppWindowKind,
  WorkspaceCreatedElsewhereEvent
} from '../../../shared/window-ownership/window-ownership-ipc-types'

export type WindowOwnershipApi = {
  readonly windowKey: string
  readonly windowKind: PreloadAppWindowKind
  get: () => Promise<WindowOwnershipSnapshot>
  onChanged: (callback: (snapshot: WindowOwnershipSnapshot) => void) => () => void
  select: (workspace: WorkspaceIdentity, options?: { focus?: boolean }) => Promise<boolean>
  onCreatedElsewhere: (callback: (event: WorkspaceCreatedElsewhereEvent) => void) => () => void
}
