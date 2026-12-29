import type {
  BrowserScreencastPointer,
  BrowserScreencastResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type {
  BrowserScreencastFrameBudget,
  BrowserScreencastLane,
  BrowserScreencastSession,
  BrowserScreencastViewport
} from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import type { ScreencastSubscriberDeliveryState } from './browser-screencast-ghost-subscriber-eviction'
import type { BrowserScreencastFrameCredit } from './browser-screencast-frame-credit'
import type { RpcBinarySender } from '../../rpc/transports/rpc-binary-sender'
import type { BrowserCommandTargetParams } from '../commands/browser-command-contracts'

export type BrowserScreencastParams = {
  format: 'jpeg' | 'png'
  quality?: number
  maxWidth?: number
  maxHeight?: number
  maxStillFrameBytes?: number
  viewportWidth?: number
  viewportHeight?: number
  deviceScaleFactor?: number
  mobile?: boolean
  fitMobileViewport?: boolean
  everyNthFrame?: number
  minFrameIntervalMs?: number
  // The viewer acks frames with browser.screencast.ack; `ready` echoes `frameAck: true`.
  frameAck?: 1
  positionedWheel?: 1
  // Dedicated viewer sockets opt into binary Ack and UpdateViewport control frames; `ready` echoes `binaryControl: true`.
  binaryControl?: 1
  // The viewer draws the page's cursor and link bubble: `ready.pointer`, then `pointer` events.
  pointerEvents?: 1
  // The viewer asks the page's permission, sign-in and open-app prompts: `pagePrompt` events.
  pagePrompts?: 1
  // The pickers the viewer's own input opens open on the viewer: `fileChooser` events.
  fileChoosers?: 1
  // The viewer draws the page's own menus: `ready.contextMenus`, then `contextMenu` events.
  contextMenus?: 1
  // The viewer draws where an agent points and presses on the page: `agentCursor` events.
  agentCursor?: 1
  // The viewer locks its input while a phone drives the page: `driver` events.
  driverEvents?: 1
  // The viewer hears the page's downloads start and end: `downloadRequested`, `downloadFinished`.
  downloads?: 1
  // With `downloads`: each finished download this host saved carries a `copyId` only this device can stream.
  downloadCopyStreams?: 1
  // The viewer saves the page as a PDF when its own input makes the page print: `print` events.
  prints?: 1
  // The viewer writes clipboard text when its own input triggers an async or dialog-interrupted copy.
  clipboardWrites?: 1
  clipboardViewerId?: string
} & BrowserCommandTargetParams

export type BrowserScreencastStartResult = {
  subscriptionId: string
  ready: Extract<BrowserScreencastResult, { type: 'ready' }>
  // Shared-page lanes must not leak through subscriber handles.
  session: Pick<BrowserScreencastSession, 'done' | 'stop' | 'updateViewport'>
  // Replay the joining snapshot once the caller's pre-ready gate opens.
  flushPendingFrame: () => void
  // After `ready`, so a prompt already open reaches a viewer that knows the stream.
  startViewerEvents: () => void
}

export type ActiveBrowserScreencastSubscriber = {
  sendBinary: RpcBinarySender
  emit?: (event: BrowserScreencastResult) => void
  done: Promise<void>
  resolveDone: () => void
  viewport: BrowserScreencastViewport
  budget: BrowserScreencastFrameBudget
  lane: ActiveBrowserScreencastLane
  pendingFrame: Uint8Array<ArrayBufferLike> | null
  pendingFrameRetry: ReturnType<typeof setTimeout> | null
  // Device identity survives reconnects; connection ids cannot replace stale subscriptions.
  pairedDeviceId?: string
  delivery: ScreencastSubscriberDeliveryState
  // Present when the viewer acks frames; `release` unregisters it from acks.
  frameCredit: { credit: BrowserScreencastFrameCredit; release: () => void } | null
  pointerEvents: boolean
  contextMenus: boolean
  // Present while the viewer hears the page's prompts, its own file pickers and prints, the agent cursor or downloads.
  stopViewerEvents: (() => void) | null
  stopBinaryControl?: (() => void) | null
  // An agent's viewer: true for a frame the page may have drawn while a filled saved password
  // blocked it, which is dropped.
  withholdFrames?: (frame: Uint8Array<ArrayBufferLike>) => boolean
}

/** Viewers that share one encoding of the page; each lane has the merged budget of its viewers. */
export type ActiveBrowserScreencastLane = {
  opened: Promise<BrowserScreencastLane>
  subscriptionIds: Set<string>
  appliedBudget: BrowserScreencastFrameBudget
  budgetUpdate?: Promise<void>
  lastFrame: { bytes: Uint8Array<ArrayBufferLike>; stillImageBytes: number } | null
}

export type ActiveBrowserScreencastPage = {
  format: 'jpeg' | 'png'
  session: BrowserScreencastSession | null
  started: Promise<BrowserScreencastSession>
  stopping: boolean
  subscribers: Map<string, ActiveBrowserScreencastSubscriber>
  viewportOwnerSubscriptionId: string | null
  /** Last viewport confirmed applied on `session`; null while a change or handoff is in flight or after failure. */
  appliedViewport?: BrowserScreencastViewport | null
  /** Monotonic counter for page-wide viewport mutations so coalesced/superseded updates cannot confirm stale sizes. */
  viewportMutationSeq?: number
  lanes: ActiveBrowserScreencastLane[]
  pointer: () => BrowserScreencastPointer
}
