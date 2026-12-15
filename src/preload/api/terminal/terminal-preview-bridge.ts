import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND as direct } from '../../../shared/backend/desktop-core-owner-switch'
import { backendUsageTransport, onPortOpen, sendStream } from '../../usage/backend-port-client'
import { invokePty, subscribeToPty } from './pty-direct-port-bridge'
import type {
  TerminalPreviewConnectResult,
  TerminalPreviewDataPayload
} from '../../../shared/terminal/replay/terminal-preview'
import type { PreloadApi } from '../../api-types'

export const terminalPreviewApi = {
  connect: (
    ptyId: string,
    opts?: { scrollbackRows?: number }
  ): Promise<TerminalPreviewConnectResult> => invokePty('terminalPreview:connect', { ptyId, opts }),
  input: (ptyId: string, data: string): Promise<boolean> =>
    invokePty('terminalPreview:input', { ptyId, data }),
  fit: (
    ptyId: string,
    cols: number,
    rows: number
  ): Promise<{ cols: number; rows: number } | null> =>
    invokePty('terminalPreview:fit', { ptyId, cols, rows }),
  ack: (ptyId: string, bytes: number): Promise<void> => {
    if (!direct) {
      return invokePty('terminalPreview:ack', { ptyId, bytes })
    }
    sendStream({ t: 'tp', c: 'terminalPreview:ack', p: { ptyId, bytes } })
    return Promise.resolve()
  },
  unsubscribe: (ptyId: string): Promise<void> => {
    const result = invokePty<void>('terminalPreview:unsubscribe', { ptyId })
    return direct ? result.catch(() => {}) : result
  },
  onData: (callback: (payload: TerminalPreviewDataPayload) => void): (() => void) =>
    subscribeToPty('terminalPreview:data', callback),
  ...(direct ? { onDeliveryChanged } : {})
} satisfies PreloadApi['terminalPreview']

function onDeliveryChanged(listener: (available: boolean) => void): () => void {
  let interrupted = false
  const offConnection = backendUsageTransport.onConnectionChanged((connected, detail) => {
    if (!connected && !detail?.initial && !interrupted) {
      interrupted = true
      listener(false)
    }
  })
  const offOpen = onPortOpen(() => {
    if (interrupted) {
      interrupted = false
      listener(true)
    }
  })
  return () => {
    offConnection()
    offOpen()
  }
}
