import type {
  WindowOwnershipSnapshot,
  WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import type { PreloadWindowKind } from '../../../shared/window-ownership/window-identity-arguments'
import type {
  OwnershipCreatedElsewhereNotice,
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice,
  OwnershipReleaseRequest,
  OwnershipReleaseResponse,
  ReopenLastClosedWindowResult
} from '../../../shared/window-ownership/window-ownership-contracts'

export type WindowOwnershipApi = {
  readonly windowKey: string
  readonly windowKind: PreloadWindowKind
  get: () => Promise<WindowOwnershipSnapshot>
  onChanged: (callback: (snapshot: WindowOwnershipSnapshot) => void) => () => void
  onMoved: (callback: (notice: OwnershipMovedNotice) => void) => () => void
  onMoveFailed: (callback: (notice: OwnershipMoveFailedNotice) => void) => () => void
  onCreatedElsewhere: (callback: (notice: OwnershipCreatedElsewhereNotice) => void) => () => void
  select: (workspace: WindowWorkspaceRef, options?: { focus?: boolean }) => Promise<{ ok: boolean }>
  release: () => Promise<{ ok: boolean }>
  reopenLastClosed: () => Promise<ReopenLastClosedWindowResult>
  openMainWindow: (options?: { openSettings?: boolean }) => Promise<{ ok: boolean }>
  onRelease: (callback: (request: OwnershipReleaseRequest) => void) => () => void
  onReleaseAborted: (callback: (payload: { transferId: string }) => void) => () => void
  replyReleased: (response: OwnershipReleaseResponse) => void
}
