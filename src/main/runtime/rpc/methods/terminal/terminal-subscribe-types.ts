import type { RemoteTerminalViewer } from '../../../terminal/view/remote-terminal-viewers'
import type { z } from 'zod'
import type { RpcContext } from '../../core'
import type { TerminalReplyQuerySequence } from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import type { CoveredOutputSignals } from '#shared/terminal/output/terminal-covered-output-signals'
import type { TerminalOutputChunk } from './terminal-stream-types'
import type { TerminalSubscribe } from '../../../../../shared/rpc-contract/terminal/terminal-stream-params'
import type { TerminalOutputBatcher } from './terminal-output-batcher'
import type { TerminalStreamOpcode } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { TerminalSubscriptionRegistration } from './terminal-subscription-registration'

export type TerminalSubscribeParams = z.infer<typeof TerminalSubscribe>
export type TerminalSubscriptionEmit = (result: unknown) => void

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
    /** The escape the image ends in; what follows the image needs it first. */
    escapeTail: string
    isEscapeTailSent: boolean
    numbering: number
    signals: CoveredOutputSignals
    /** Output arrived that the image shows. */
    hasLateOutput?: true
  } | null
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
