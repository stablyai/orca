import type { RemoteDesktopError } from '../../shared/remote-desktop/remote-desktop-contract'
import type { RemoteDesktopStreamEvent } from '../../shared/rpc-contract/remote-desktop-params'

// Covers the paired host starting its agent and answering `ready`.
const READY_TIMEOUT_MS = 20_000

/** What a paired Topo host's `remoteDesktop.stream` delivers, plus transport-level endings. */
export type RemoteDesktopRuntimeEvent =
  | RemoteDesktopStreamEvent
  | { type: 'end' }
  | { type: 'error'; message: string; code?: string }

export type RemoteDesktopRuntimeStream = {
  write: (subscriptionId: string, base64: string) => Promise<void>
  close: () => void
}

export type OpenRemoteDesktopRuntimeStream = (
  environmentId: string,
  onEvent: (event: RemoteDesktopRuntimeEvent) => void
) => Promise<RemoteDesktopRuntimeStream>

export type RemoteDesktopTransport = { write: (bytes: Uint8Array) => void; close: () => void }

export type RemoteDesktopRuntimeConnection = {
  /** One-time password from the host's agent; null when the host serves a system VNC server. */
  password: string | null
  transport: RemoteDesktopTransport
  /** Starts delivery. Bytes that arrived earlier replay first, after the caller has seen the session. */
  attach: (handlers: {
    data: (bytes: Uint8Array) => void
    ended: (error: RemoteDesktopError) => void
  }) => void
}

type Ready = { subscriptionId: string; password: string | null }

/** Opens a paired host's screen over the runtime channel and waits for its agent to be ready. */
export async function connectRemoteDesktopRuntime(
  openRuntimeStream: OpenRemoteDesktopRuntimeStream,
  environmentId: string
): Promise<
  | { ok: true; connection: RemoteDesktopRuntimeConnection }
  | { ok: false; error: RemoteDesktopError }
> {
  const early: Uint8Array[] = []
  let pendingEnd: RemoteDesktopError | null = null
  let handlers: Parameters<RemoteDesktopRuntimeConnection['attach']>[0] | null = null
  let settle: (result: Ready | RemoteDesktopError) => void = () => undefined
  const ready = new Promise<Ready | RemoteDesktopError>((resolve) => {
    settle = resolve
  })
  const ended = (error: RemoteDesktopError): void => {
    if (handlers) {
      handlers.ended(error)
    } else {
      pendingEnd ??= error
      settle(error)
    }
  }

  let stream: RemoteDesktopRuntimeStream
  try {
    stream = await openRuntimeStream(environmentId, (event) => {
      switch (event.type) {
        case 'ready':
          settle({
            subscriptionId: event.subscriptionId,
            password: event.credential?.password ?? null
          })
          return
        case 'data': {
          const bytes = Buffer.from(event.data, 'base64')
          if (handlers) {
            handlers.data(bytes)
          } else {
            early.push(bytes)
          }
          return
        }
        case 'closed':
          ended(
            event.error?.code === 'vnc_unreachable'
              ? { code: 'vnc_unreachable', message: event.error.message }
              : {
                  code: 'session_lost',
                  message: event.error?.message ?? 'The remote desktop connection closed.'
                }
          )
          return
        case 'error':
          ended({ code: 'session_lost', message: event.message })
          return
        case 'end':
          ended({ code: 'session_lost', message: 'The remote desktop connection closed.' })
      }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      error: {
        code: 'session_lost',
        message: `Could not open the host's remote desktop: ${message}`
      }
    }
  }

  const timer = setTimeout(
    () =>
      settle({
        code: 'session_lost',
        message: 'The host did not start its remote desktop in time.'
      }),
    READY_TIMEOUT_MS
  )
  const opened = await ready
  clearTimeout(timer)
  if ('code' in opened) {
    stream.close()
    return { ok: false, error: opened }
  }

  // One write at a time keeps keystrokes in order across requests.
  let writes = Promise.resolve()
  return {
    ok: true,
    connection: {
      password: opened.password,
      transport: {
        write: (bytes) => {
          const base64 = Buffer.from(bytes).toString('base64')
          writes = writes
            .then(() => stream.write(opened.subscriptionId, base64))
            .catch(() => undefined)
        },
        close: () => stream.close()
      },
      attach: (next) => {
        setImmediate(() => {
          for (const bytes of early.splice(0)) {
            next.data(bytes)
          }
          handlers = next
          if (pendingEnd) {
            next.ended(pendingEnd)
          }
        })
      }
    }
  }
}
