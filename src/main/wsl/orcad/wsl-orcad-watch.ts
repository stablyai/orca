/** Hold an unwritten bridge as liveness watch/port probe: orcad closes it on socket loss or distro stop. Measured exits arrive ~69ms/~40ms respectively; exit codes still require independent liveness evidence. */
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import {
  openOrcadStdioBridgeChannel,
  resolveOrcadStdioBridge
} from '../../managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge'
import {
  OrcadStdioBridgeDecoder,
  type OrcadStdioBridgeSignal
} from '../../managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge-stream'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'

export type WslOrcadWatch = {
  /** `ready` holds a live channel; anything else holds nothing. */
  signal: 'ready' | 'refused' | 'unverifiable'
  /** Called once, with the bridge's exit code, when a `ready` watch ends on its own. */
  onExit(listener: (code: number | null) => void): void
  close(): void
  /** Whether it currently proves orcad answers on its port (false while it holds no open path). */
  proving(): boolean
  /** Called each time it stops proving without an exit, so the next check can come sooner. */
  onIdle?(listener: () => void): void
}

const WATCH_OPEN_TIMEOUT_MS = 10_000

function inertWatch(signal: 'refused' | 'unverifiable'): WslOrcadWatch {
  return { signal, onExit: () => {}, close: () => {}, proving: () => false }
}

/** No watch, and no verdict: what a liveness probe answers when it may not touch the distro. */
export function unverifiableWslOrcadWatch(): WslOrcadWatch {
  return inertWatch('unverifiable')
}

export async function openWslOrcadWatch(
  transport: OrcadHostTransport,
  port: number,
  timeoutMs = WATCH_OPEN_TIMEOUT_MS
): Promise<WslOrcadWatch> {
  let channel: RemoteCommandChannel
  try {
    channel = await openOrcadStdioBridgeChannel(
      transport,
      await resolveOrcadStdioBridge(transport, port)
    )
  } catch {
    return inertWatch('unverifiable')
  }
  return watchChannel(channel, timeoutMs)
}

/** Exported for tests: any channel speaking the bridge's sentinel protocol. */
export function watchChannel(
  channel: RemoteCommandChannel,
  timeoutMs: number
): Promise<WslOrcadWatch> {
  const decoder = new OrcadStdioBridgeDecoder('raw')
  let exitCode: number | null = null
  let ended = false
  let closedByUs = false
  let exitListener: ((code: number | null) => void) | null = null
  const close = (): void => {
    closedByUs = true
    try {
      channel.close()
    } catch {
      // Already gone.
    }
    decoder.destroy()
  }
  channel.on('exit', (code: unknown) => {
    exitCode = typeof code === 'number' ? code : null
  })
  channel.on('error', () => {})
  decoder.on('error', () => {})
  decoder.resume()
  channel.pipe(decoder)
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => settle('unverifiable'), timeoutMs)
    function settle(signal: OrcadStdioBridgeSignal | 'unverifiable'): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      if (signal !== 'ready') {
        close()
        resolve(inertWatch(signal === 'refused' ? 'refused' : 'unverifiable'))
        return
      }
      resolve({
        signal: 'ready',
        onExit: (listener) => {
          exitListener = listener
          if (ended && !closedByUs) {
            listener(exitCode)
          }
        },
        close,
        proving: () => !ended && !closedByUs
      })
    }
    decoder.on('signal', (signal: OrcadStdioBridgeSignal) => settle(signal))
    channel.on('close', (code: unknown) => {
      ended = true
      exitCode ??= typeof code === 'number' ? code : null
      settle('unverifiable')
      if (!closedByUs) {
        exitListener?.(exitCode)
        exitListener = null
      }
    })
  })
}
