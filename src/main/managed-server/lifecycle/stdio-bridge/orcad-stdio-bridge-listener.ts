import { createServer, type Socket } from 'node:net'
import type { WslMoveConnectWait } from '#shared/wsl-move/wsl-move-host-drop'
import type { OrcadStdioBridgeMode } from './orcad-stdio-bridge-script'
import {
  OrcadStdioBridgeBase64Encoder,
  OrcadStdioBridgeDecoder,
  type OrcadStdioBridgeSignal
} from './orcad-stdio-bridge-stream'
import type { RemoteCommandChannel } from '../../install/remote-install-transport'
import type {
  PortForwardStartOptions,
  StartedPortForward
} from '../../../ssh/port-forwarding/ssh-port-forward-provider'
import { listenForPortForward } from '../../../ssh/port-forwarding/ssh2-port-forward-provider'

// OpenSSH defaults to 10 sessions; cap bridges at 8 to leave capacity for exec work.
const ORCAD_STDIO_BRIDGE_MAX_CHANNELS = 8
const ORCAD_STDIO_BRIDGE_QUEUE_TIMEOUT_MS = 30_000

/** Fails every waiting connection too: admitting them would ask again for the login that was just refused. */
export class OrcadStdioBridgeLoginLostError extends Error {}

/** Follows one socket until the server's first byte. */
export type OrcadStdioBridgeDial = {
  waitFor: (wait: WslMoveConnectWait) => void
  answered: () => void
  closed: () => void
}

type OrcadStdioBridgeChannelFactory = (dial?: OrcadStdioBridgeDial) => Promise<{
  channel: RemoteCommandChannel
  mode: OrcadStdioBridgeMode
}>

export async function listenOrcadStdioBridge(
  options: PortForwardStartOptions,
  openChannel: OrcadStdioBridgeChannelFactory,
  maxChannels = ORCAD_STDIO_BRIDGE_MAX_CHANNELS,
  onRefused?: (channel: RemoteCommandChannel) => void,
  watchDial?: () => OrcadStdioBridgeDial
): Promise<StartedPortForward> {
  const sockets = new Set<Socket>()
  const channels = new Set<RemoteCommandChannel>()
  const waiting: {
    socket: Socket
    dial: OrcadStdioBridgeDial | undefined
    timer: ReturnType<typeof setTimeout>
  }[] = []
  let open = 0
  let closed = false

  const admitNext = (): void => {
    while (open < maxChannels) {
      const next = waiting.shift()
      if (!next) {
        return
      }
      clearTimeout(next.timer)
      void bridgeSocket(next.socket, next.dial)
    }
  }
  const release = (): void => {
    open -= 1
    admitNext()
  }

  const bridgeSocket = async (socket: Socket, dial?: OrcadStdioBridgeDial): Promise<void> => {
    if (closed || socket.destroyed) {
      return
    }
    open += 1
    let opened: Awaited<ReturnType<OrcadStdioBridgeChannelFactory>>
    try {
      opened = await openChannel(dial)
    } catch (error) {
      console.warn(`[ssh] orca stdio bridge channel open failed for ${options.connectionId}`, error)
      socket.destroy()
      if (error instanceof OrcadStdioBridgeLoginLostError) {
        for (const refused of waiting.splice(0)) {
          refused.socket.destroy()
        }
      }
      release()
      return
    }
    const { channel, mode } = opened
    channel.once('close', release)
    if (closed || socket.destroyed) {
      if (!closed) {
        console.warn(`[ssh] orca stdio bridge closed before piping for ${options.connectionId}`)
      }
      discardChannel(channel)
      return
    }
    channels.add(channel)
    channel.once('close', () => channels.delete(channel))
    pipeSocketThroughBridge(socket, channel, mode, options.connectionId, onRefused, dial)
  }

  // Why noDelay: bridged orcad RPC carries keystroke echo; Nagle would hold small writes behind an unacked segment.
  const server = createServer({ noDelay: true }, (socket) => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    const dial = watchDial?.()
    const entry = {
      socket,
      dial,
      timer: setTimeout(() => {
        console.warn(
          `[ssh] orca stdio bridge socket for ${options.connectionId} timed out waiting for a channel`
        )
        socket.destroy()
      }, ORCAD_STDIO_BRIDGE_QUEUE_TIMEOUT_MS)
    }
    socket.on('close', () => {
      sockets.delete(socket)
      dial?.closed()
      clearTimeout(entry.timer)
      const index = waiting.indexOf(entry)
      if (index !== -1) {
        waiting.splice(index, 1)
      }
    })
    waiting.push(entry)
    admitNext()
  })

  await listenForPortForward(server, options.localHost, options.localPort)
  const address = server.address()
  const localPort = typeof address === 'object' && address ? address.port : options.localPort
  const entry = {
    id: options.id,
    connectionId: options.connectionId,
    localPort,
    remoteHost: options.remoteHost,
    remotePort: options.remotePort,
    label: options.label
  }

  const close = (): Promise<void> => {
    if (closed) {
      return Promise.resolve()
    }
    closed = true
    for (const { timer } of waiting.splice(0)) {
      clearTimeout(timer)
    }
    for (const channel of channels) {
      discardChannel(channel)
    }
    for (const socket of sockets) {
      socket.destroy()
    }
    return new Promise((resolve) => server.close(() => resolve()))
  }
  return { entry, close, dispose: () => void close() }
}

function pipeSocketThroughBridge(
  socket: Socket,
  channel: RemoteCommandChannel,
  mode: OrcadStdioBridgeMode,
  connectionId: string,
  onRefused?: (channel: RemoteCommandChannel) => void,
  dial?: OrcadStdioBridgeDial
): void {
  const decoder = new OrcadStdioBridgeDecoder(mode)
  // Refused dials close only their socket, matching forwarding-channel refusal.
  decoder.once('signal', (signal: OrcadStdioBridgeSignal) => {
    if (signal === 'ready') {
      dial?.waitFor('server_silent')
    } else {
      console.warn(`[ssh] orca stdio bridge refused by host for ${connectionId}: ${signal}`)
      socket.destroy()
      closeChannel(channel)
      if (signal === 'refused') {
        onRefused?.(channel)
      }
    }
  })
  decoder.on('error', (error) => {
    console.warn(`[ssh] orca stdio bridge decoder error for ${connectionId}`, error)
    socket.destroy()
    closeChannel(channel)
  })
  channel.pipe(decoder).pipe(socket)
  if (dial) {
    decoder.once('data', dial.answered)
  }
  if (mode === 'base64') {
    socket.pipe(new OrcadStdioBridgeBase64Encoder()).pipe(channel)
  } else {
    socket.pipe(channel)
  }
  channel.stderr.resume()
  channel.on('error', (error) => {
    console.warn(`[ssh] orca stdio bridge channel error for ${connectionId}`, error)
    socket.destroy()
  })
  channel.on('close', () => {
    if (!socket.writableEnded) {
      socket.destroy()
    }
  })
  socket.on('close', () => discardChannel(channel))
}

// ssh2 withholds 'close' until 'end'; unpipe first so pipe backpressure cannot re-pause the drain.
function discardChannel(channel: RemoteCommandChannel): void {
  channel.unpipe()
  channel.resume()
  channel.stderr.resume()
  closeChannel(channel)
}

function closeChannel(channel: RemoteCommandChannel): void {
  try {
    channel.close()
  } catch {
    // Ignore teardown callbacks after the host transport drops.
  }
}
