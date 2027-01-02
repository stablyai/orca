import type { BotOpenRequest } from '#shared/window-ownership/bot-open-request'
import type {
  WindowOwnershipSnapshot,
  WindowWorkspaceRef
} from '#shared/window-ownership/window-claims'
import type { PreloadWindowKind } from '#shared/window-ownership/window-identity-arguments'
import type {
  CrossWindowNotesSendTarget,
  OtherWindowTabOverview,
  OwnershipAgentLaunchAck,
  OwnershipAgentLaunchRequest,
  OwnershipAgentLaunchResult,
  OwnershipCreatedElsewhereNotice,
  OwnershipHeldInputSettledNotice,
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice,
  OwnershipNotesSendTargetsQuery,
  OwnershipNotesSendTargetsReply,
  OwnershipReleaseRequest,
  OwnershipReleaseResponse,
  OwnershipSendNotesSettledNotice,
  OwnershipSendNotesToAgentInput,
  OwnershipSendNotesToAgentReply,
  OwnershipSendNotesToAgentRequest,
  OwnershipSendNotesToAgentResult,
  TabSpotQuestion,
  TabWorkspaceSpot,
  WindowDropTab,
  WindowDropHighlightRequest,
  WindowDropHighlight
} from '#shared/window-ownership/window-ownership-contracts'

import type {
  FloatingRowEvent,
  FloatingRowMessage
} from '#shared/window-ownership/floating-drag-row-contract'

export type WindowOwnershipApi = {
  readonly windowKey: string
  readonly windowKind: PreloadWindowKind
  get: () => Promise<WindowOwnershipSnapshot>
  dropTarget?: (screenX: number, screenY: number) => Promise<string | null>
  /** Where the window under this point would put the tab in one of its workspaces. */
  tabSpot?: (
    screenX: number,
    screenY: number,
    tab: WindowDropTab
  ) => Promise<TabWorkspaceSpot | null>
  onTabSpotAsked?: (callback: (question: TabSpotQuestion | null) => void) => () => void
  answerTabSpot?: (seq: number, spot: TabWorkspaceSpot | null) => void
  updateDropHighlight?: (request: WindowDropHighlightRequest | null) => void
  /** Present only where a floating dragged row is supported. */
  floatingRow?: {
    readonly send: (message: FloatingRowMessage) => void
    readonly onEvent: (callback: (event: FloatingRowEvent) => void) => () => void
  }
  onDropHighlightChanged?: (callback: (state: WindowDropHighlight | null) => void) => () => void
  /** Tabs of split workspaces in other windows, and of the `alsoIn` workspaces they show whole. */
  listOtherWindowTabs?: (
    alsoIn?: readonly WindowWorkspaceRef[]
  ) => Promise<readonly OtherWindowTabOverview[]>
  onChanged: (callback: (snapshot: WindowOwnershipSnapshot) => void) => () => void
  onMoved: (callback: (notice: OwnershipMovedNotice) => void) => () => void
  onMoveFailed: (callback: (notice: OwnershipMoveFailedNotice) => void) => () => void
  onCreatedElsewhere: (callback: (notice: OwnershipCreatedElsewhereNotice) => void) => () => void
  select: (
    workspace: WindowWorkspaceRef,
    options?: {
      focus?: boolean
      tabId?: string
      portUrl?: string
      revealFolderPath?: string
      providesInitialSurface?: boolean
    }
  ) => Promise<{ ok: boolean }>
  openBot?: (request: BotOpenRequest, pdfTurn?: number) => Promise<{ ok: boolean }>
  cancelPdfPageOpen?: (turn: number) => Promise<void>
  onPdfPageOpenRevoked?: (callback: (handle: string) => void) => () => void
  claimPdfPageOpen?: (handle: string) => Promise<boolean>
  releasePdfPageClaim?: (handle: string) => Promise<void>
  finishPdfPageClaim?: (handle: string) => Promise<void>
  onBotOpen?: (callback: (request: BotOpenRequest) => void) => () => void
  consumePendingBotOpen?: () => Promise<BotOpenRequest | null>
  onMoveRemoteFolderToNewWindow?: (callback: (ref: WindowWorkspaceRef) => void) => () => void
  launchAgent: (request: OwnershipAgentLaunchRequest) => Promise<OwnershipAgentLaunchResult>
  onLaunchAgent: (callback: (request: OwnershipAgentLaunchRequest) => void) => () => void
  replyLaunchAgentResult: (ack: OwnershipAgentLaunchAck) => void
  listNotesSendTargets?: (
    workspace: WindowWorkspaceRef
  ) => Promise<readonly CrossWindowNotesSendTarget[]>
  onNotesSendTargetsRequest?: (
    callback: (query: OwnershipNotesSendTargetsQuery) => void
  ) => () => void
  replyNotesSendTargets?: (reply: OwnershipNotesSendTargetsReply) => void
  sendNotesToAgent?: (
    request: OwnershipSendNotesToAgentInput
  ) => Promise<OwnershipSendNotesToAgentResult>
  onSendNotesToAgentRequest?: (
    callback: (request: OwnershipSendNotesToAgentRequest) => void
  ) => () => void
  replySendNotesToAgent?: (reply: OwnershipSendNotesToAgentReply) => void
  onSendNotesSettled?: (callback: (notice: OwnershipSendNotesSettledNotice) => void) => () => void
  onRelease: (callback: (request: OwnershipReleaseRequest) => void) => () => void
  onReleaseAborted: (callback: (payload: { transferId: string }) => void) => () => void
  onHeldInputSettled?: (callback: (notice: OwnershipHeldInputSettledNotice) => void) => () => void
  replyReleased: (response: OwnershipReleaseResponse) => void
}
