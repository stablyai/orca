import type { BrowserWindow, WebContents } from 'electron'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type {
  CodexHomePtySpawnedLifecycleArgs,
  PrepareCodexSessionResume
} from '../../pty/host-env/types'

export type PtyDataPayload = {
  id: string
  data: string
  seq?: number
  rawLength?: number
  transformed?: boolean
  background?: boolean
  droppedOutput?: boolean
  /** The stream is inside an escape (or at an unknown point) where `data` begins, so it cannot resume a stream after a gap. */
  midEscape?: true | 'unknown'
}

export type RendererPtyDeliveryAccounting = {
  sentChars: number
  ackedChars: number
  lastSendAtMs: number
  lastAckAtMs: number | null
}

export type SerializeResult = {
  data: string
  cols: number
  rows: number
  seq?: number
  lastTitle?: string
  kittyKeyboardFlags?: number
} | null

export type PtyIpcSessionOptions = {
  prepareCodexSessionResume?: PrepareCodexSessionResume
  awaitLocalPtyStartup?: () => Promise<void>
  awaitLocalPtyProviderStartup?: () => Promise<void>
  // Recovery reload must preserve live in-process PTYs until restore re-adopts them (#5787).
  isRecoveryReloadInFlight?: (webContentsId: number) => boolean
  onCodexHomePtySpawned?: (args: CodexHomePtySpawnedLifecycleArgs) => void
  onPtyExit?: (id: string, exitSequence: number) => void
  onRuntimePtyAttached?: (
    id: string,
    incarnationId: string | undefined,
    provider: IPtyProvider
  ) => void
  /** The OS appearance, for a 'system' theme; absent on a host with no display. */
  systemPrefersDark?: () => boolean
}

export type PtyRendererDelivery = Pick<
  BrowserWindow,
  'isDestroyed' | 'isFocused' | 'isVisible' | 'isMinimized'
> & {
  webContents: Pick<WebContents, 'id' | 'isDestroyed' | 'send' | 'on' | 'removeListener'>
}
