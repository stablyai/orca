import type { BotOpenRequest } from '../../../shared/window-ownership/bot-open-request'
import type {
  WindowOwnershipSnapshot,
  WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import type { PreloadWindowKind } from '../../../shared/window-ownership/window-identity-arguments'
import type {
  OtherWindowTabOverview,
  OwnershipAgentLaunchAck,
  OwnershipAgentLaunchRequest,
  OwnershipAgentLaunchResult,
  OwnershipCreatedElsewhereNotice,
  OwnershipHeldInputSettledNotice,
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice,
  OwnershipReleaseRequest,
  OwnershipReleaseResponse,
  WindowDropHighlightRequest,
  WindowDropHighlightState
} from '../../../shared/window-ownership/window-ownership-contracts'

export type WindowOwnershipApi = {
  readonly windowKey: string
  readonly windowKind: PreloadWindowKind
  get: () => Promise<WindowOwnershipSnapshot>
  dropTarget?: (screenX: number, screenY: number) => Promise<string | null>
  updateDropHighlight?: (request: WindowDropHighlightRequest | null) => void
  onDropHighlightChanged?: (
    callback: (state: WindowDropHighlightState | null) => void
  ) => () => void
  listOtherWindowTabs?: () => Promise<readonly OtherWindowTabOverview[]>
  onChanged: (callback: (snapshot: WindowOwnershipSnapshot) => void) => () => void
  onMoved: (callback: (notice: OwnershipMovedNotice) => void) => () => void
  onMoveFailed: (callback: (notice: OwnershipMoveFailedNotice) => void) => () => void
  onCreatedElsewhere: (callback: (notice: OwnershipCreatedElsewhereNotice) => void) => () => void
  select: (
    workspace: WindowWorkspaceRef,
    options?: { focus?: boolean; tabId?: string; portUrl?: string; revealFolderPath?: string }
  ) => Promise<{ ok: boolean }>
  openBot?: (request: BotOpenRequest) => Promise<{ ok: boolean }>
  onBotOpen?: (callback: (request: BotOpenRequest) => void) => () => void
  consumePendingBotOpen?: () => Promise<BotOpenRequest | null>
  onMoveRemoteFolderToNewWindow?: (callback: (ref: WindowWorkspaceRef) => void) => () => void
  launchAgent: (request: OwnershipAgentLaunchRequest) => Promise<OwnershipAgentLaunchResult>
  onLaunchAgent: (callback: (request: OwnershipAgentLaunchRequest) => void) => () => void
  replyLaunchAgentResult: (ack: OwnershipAgentLaunchAck) => void
  onRelease: (callback: (request: OwnershipReleaseRequest) => void) => () => void
  onReleaseAborted: (callback: (payload: { transferId: string }) => void) => () => void
  onHeldInputSettled?: (callback: (notice: OwnershipHeldInputSettledNotice) => void) => () => void
  replyReleased: (response: OwnershipReleaseResponse) => void
}
