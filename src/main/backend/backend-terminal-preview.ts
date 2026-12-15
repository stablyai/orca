import { windowHearsPty } from '../runtime/client/events/window-relay-guard'
import type { BackendDocumentDirect } from './backend-document-peers'
import type { BackendDocumentBinding } from '../../shared/backend/backend-service-contract'
import {
  allowsTerminalChannel,
  type BackendStreamFrame
} from '../../shared/backend/backend-terminal-port-contract'
import {
  registerTerminalPreviewHandlers,
  type PreviewHandler
} from '../ipc/terminal-views/terminal-preview'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type PreviewSender = {
  id: number
  binding: BackendDocumentBinding
  lifetime: AbortController
  isDestroyed(): boolean
  send(channel: string, payload: unknown): void
}

export class BackendTerminalPreview {
  private readonly senders = new Map<number, PreviewSender>()
  private readonly handlers = new Map<string, PreviewHandler<PreviewSender>>()

  constructor(runtime: OrcaRuntimeService) {
    registerTerminalPreviewHandlers<PreviewSender>(
      runtime,
      {
        handle: (channel, handler) => this.handlers.set(channel, handler)
      },
      {
        isAllowedRenderer: (sender) => this.senders.get(sender.id) === sender,
        watchRendererGone: ({ lifetime }) => ({
          signal: lifetime.signal,
          dispose: () => lifetime.abort()
        })
      }
    )
  }

  withPty(pty: Required<BackendDocumentDirect>): Required<BackendDocumentDirect> {
    return {
      onAdmit: (binding, send) => {
        pty.onAdmit(binding, send)
        this.admit(binding, send)
      },
      onRetire: (binding, reason) => {
        this.retire(binding)
        pty.onRetire(binding, reason)
      },
      closeRetired: (id) => pty.closeRetired(id),
      onStream: (binding, frame) => {
        if (frame.t === 'tp') {
          if (this.senders.get(binding.webContentsId)?.binding === binding) {
            this.dispatch(binding, frame.c, frame.p)
          }
        } else {
          pty.onStream(binding, frame)
        }
      },
      invoke: async (binding, method, params, signal) => {
        if (!signal.aborted && method.startsWith('terminalPreview:')) {
          return this.dispatch(binding, method, params)
        }
        return pty.invoke(binding, method, params, signal)
      }
    }
  }

  private admit(
    binding: BackendDocumentBinding,
    send: (frame: BackendStreamFrame) => boolean
  ): void {
    if (!allowsTerminalChannel(binding, 'terminalPreview:data')) {
      return
    }
    const id = binding.webContentsId
    this.senders.get(id)?.lifetime.abort()
    const lifetime = new AbortController()
    this.senders.set(id, {
      id,
      binding,
      lifetime,
      isDestroyed: () => lifetime.signal.aborted,
      send(channel, payload) {
        if (!isVisiblePreview(payload) || !send({ t: 'tp', c: channel, p: payload })) {
          throw new Error('Preview document is unavailable.')
        }
      }
    })
  }

  private retire(binding: BackendDocumentBinding): void {
    const sender = this.senders.get(binding.webContentsId)
    if (sender?.binding === binding) {
      this.senders.delete(sender.id)
      sender.lifetime.abort()
    }
  }

  private dispatch(binding: BackendDocumentBinding, channel: string, params: unknown): unknown {
    const sender = this.senders.get(binding.webContentsId)
    const handler = this.handlers.get(channel)
    if (sender?.binding !== binding || !handler) {
      throw new Error('Terminal preview is unavailable.')
    }
    return handler({ sender }, isVisiblePreview(params) ? params : {})
  }

  dispose(): void {
    for (const sender of this.senders.values()) {
      this.retire(sender.binding)
    }
  }
}

function isVisiblePreview(value: unknown): value is { ptyId: string } {
  return (
    !!value &&
    typeof value === 'object' &&
    'ptyId' in value &&
    typeof value.ptyId === 'string' &&
    windowHearsPty(value.ptyId)
  )
}
