import type { RemoteTerminalViewer } from '../../../terminal/view/remote-terminal-viewers'
import type { z } from 'zod'
import type { RpcContext } from '../../core'
import type { TerminalReplyQuerySequence } from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import type { PtyUnreadOutputs } from '../../../terminal/output/pty-unread-output'
import type { UnreadOutputReader } from '#shared/terminal/output/unread-terminal-output'
import type { TerminalOutputChunk } from './terminal-stream-types'
import type { TerminalSubscribe } from '../../../../../shared/rpc-contract/terminal/terminal-stream-params'
import type { TerminalOutputBatcher } from './terminal-output-batcher'
import type { TerminalStreamOpcode } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { TerminalSubscriptionRegistration } from './terminal-subscription-registration'

export type TerminalSubscribeParams = z.infer<typeof TerminalSubscribe>
type TerminalSubscriptionEmit = (result: unknown) => void

export type TerminalSubscriptionArgs = {
  params: TerminalSubscribeParams
  runtime: RpcContext['runtime']
  registration: TerminalSubscriptionRegistration
  sendBinary: RpcContext['sendBinary']
  registerBinaryStreamHandler: RpcContext['registerBinaryStreamHandler']
  emit: TerminalSubscriptionEmit
  ptyId: string
  clientId: string | undefined
  // The authenticated device, whose departure ends this view; request ids are client-declared.
  viewer: RemoteTerminalViewer
  pairedDeviceId: string | undefined
  getDesktopBridgeRequesterPeerKey?: () => string | undefined
  isMobile: boolean
  supportsDesktopViewportClaims: boolean
  supportsWriteUnavailable: boolean
  /** The stream's snapshot reached the client and it is now live. */
  onEstablished?: () => void
  missingHeadlessStateBeforeMobileFit: boolean
  rendererMountRequestedBeforePty: boolean
  serializerGenerationBeforeMobileFit: number
}

export type TerminalSubscribeBinaryState = {
  readonly streamId: number
  readonly remoteDesktopSubscriptionKey: string
  closed: boolean
  buffering: boolean
  pendingRemoteDesktopViewport: { cols: number; rows: number } | null
  lastResizeCols: number | undefined
  resizeGeneration: number
  pendingOutput: TerminalOutputChunk[]
  pendingOutputBytes: number
  pendingOutputOverflowed: boolean
  /** The first image sent, until output past it arrives; a daemon's image can be ahead of the output. */
  firstImage?: {
    seq: number
    /** The unfinished escape that the phone is in, from the image or from nothing. */
    openEscape: string
    /** Of a string that ended right before the phone came, `openEscape` is all that is left to send. */
    isStringOver?: boolean
    numbering: number
  } | null
  /** What the first image replaces; released once output past it arrives. */
  unreadOutput: { reader: UnreadOutputReader } & ReturnType<PtyUnreadOutputs['retain']>
  readonly receivedSeq: () => number
  readonly pendingQuerySequences: TerminalReplyQuerySequence[]
  pendingQueryOverflowed: boolean
  canSeedHeadlessFromRenderer?: boolean
  lateRendererReadyPromise: Promise<boolean> | null
  abortRendererMountWait: () => void
  outputBatcher: TerminalOutputBatcher
  unsubscribeResize: () => void
  unsubscribeFit: () => void
  registeredRemoteDesktopDriver: boolean
  displayMode: string
  readonly streamClosed: Promise<void>
  readonly sendFrame: (
    opcode: TerminalStreamOpcode,
    payload?: Uint8Array<ArrayBufferLike>,
    frameSeq?: number
  ) => void
}
