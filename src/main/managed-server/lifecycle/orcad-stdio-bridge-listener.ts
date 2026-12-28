import { createServer, type Socket } from 'node:net'
import type { OrcadStdioBridgeMode } from './orcad-stdio-bridge-script'
import {
  OrcadStdioBridgeBase64Encoder,
  OrcadStdioBridgeDecoder,
  type OrcadStdioBridgeSignal
} from './orcad-stdio-bridge-stream'
import type { RemoteCommandChannel } from '../install/remote-install-transport'
import type {
  PortForwardStartOptions,
  StartedPortForward
} from '../../ssh/port-forwarding/ssh-port-forward-provider'
import { listenForPortForward } from '../../ssh/port-forwarding/ssh2-port-forward-provider'

// OpenSSH defaults to 10 sessions; cap bridges at 8 to leave capacity for exec work.
export const ORCAD_STDIO_BRIDGE_MAX_CHANNELS = 8
const ORCAD_STDIO_BRIDGE_QUEUE_TIMEOUT_MS = 30_000

/** Fails every waiting connection too: admitting them would ask again for the login that was just refused. */
export class OrcadStdioBridgeLoginLostError extends Error {}

type OrcadStdioBridgeChannelFactory = () => Promise<{
  channel: RemoteCommandChannel
  mode: OrcadStdioBridgeMode
}>

export function createOrcadBridgeSocketHandler(
  options: PortForwardStartOptions,
  openChannel: OrcadStdioBridgeChannelFactory,
  maxChannels = ORCAD_STDIO_BRIDGE_MAX_CHANNELS,
  onRefused?: (channel: RemoteCommandChannel) => void,
  onOpenFailure?: () => void
) {
  const sockets = new Set<Socket>()
  const channels = new Set<RemoteCommandChannel>()
  const waiting: {
    socket: Socket
    timer: ReturnType<typeof setTimeout>
    settle: (handled: boolean) => void
  }[] = []
  let open = 0
  let closed = false

  const admitNext = (): void => {
    while (open < maxChannels) {
      const next = waiting.shift()
      if (!next) {
        return
      }
      next.settle(true)
      void bridgeSocket(next.socket)
    }
  }
  const release = (): void => {
    open -= 1
    admitNext()
  }

  // Return only unopened sockets to the original listener. A channel may
  // have already sent bytes by the time the bridge fails to signal ready.
  const reportFailure = (loginLost = false): void => {
    if (closed) {
      return
    }
    onOpenFailure?.()
    if (loginLost || onOpenFailure) {
      for (const entry of waiting.splice(0)) {
        if (loginLost) {
          entry.socket.destroy()
        }
        entry.settle(entry.socket.destroyed)
      }
    }
  }

  const bridgeSocket = async (socket: Socket): Promise<void> => {
    if (closed || socket.destroyed) {
      return
    }
    open += 1
    let opened: Awaited<ReturnType<OrcadStdioBridgeChannelFactory>>
    try {
      opened = await openChannel()
    } catch (error) {
      if (closed) {
        release()
        return
      }
      console.warn(`[ssh] orca stdio bridge channel open failed for ${options.connectionId}`, error)
      const loginLost = error instanceof OrcadStdioBridgeLoginLostError
      if (!socket.destroyed || loginLost) {
        reportFailure(loginLost)
      }
      socket.destroy()
      release()
      return
    }
    const { channel, mode } = opened
    if (closed || socket.destroyed) {
      if (!closed) {
        console.warn(`[ssh] orca stdio bridge closed before piping for ${options.connectionId}`)
      }
      channel.once('close', release)
      discardChannel(channel)
      return
    }
    channels.add(channel)
    channel.once('close', () => channels.delete(channel))
    pipeSocketThroughBridge(socket, channel, mode, options.connectionId, onRefused, reportFailure)
    // The early-close handler must return waiting sockets before we reuse this slot.
    channel.once('close', release)
  }

  const accept = (socket: Socket): Promise<boolean> => {
    if (closed || socket.destroyed) {
      socket.destroy()
      return Promise.resolve(true)
    }
    const pending = Promise.withResolvers<boolean>()
    sockets.add(socket)
    const onError = () => socket.destroy()
    const onClose = (): void => {
      sockets.delete(socket)
      const index = waiting.indexOf(entry)
      if (index !== -1) {
        waiting.splice(index, 1)
        entry.settle(true)
      }
    }
    socket.on('error', onError)
    socket.once('close', onClose)
    const entry = {
      socket,
      settle: (handled: boolean) => {
        clearTimeout(entry.timer)
        if (!handled) {
          sockets.delete(socket)
          socket.off('close', onClose)
          socket.off('error', onError)
        }
        pending.resolve(handled)
      },
      timer: setTimeout(() => {
        console.warn(
          `[ssh] orca stdio bridge socket for ${options.connectionId} timed out waiting for a channel`
        )
        socket.destroy()
      }, ORCAD_STDIO_BRIDGE_QUEUE_TIMEOUT_MS)
    }
    waiting.push(entry)
    admitNext()
    return pending.promise
  }

  const dispose = (): void => {
    closed = true
    for (const entry of waiting.splice(0)) {
      entry.settle(true)
    }
    for (const channel of channels) {
      discardChannel(channel)
    }
    for (const socket of sockets) {
      socket.destroy()
    }
  }
  return { accept, dispose }
}

export async function listenOrcadStdioBridge(
  options: PortForwardStartOptions,
  openChannel: OrcadStdioBridgeChannelFactory,
  maxChannels = ORCAD_STDIO_BRIDGE_MAX_CHANNELS,
  onRefused?: (channel: RemoteCommandChannel) => void
): Promise<StartedPortForward> {
  const handler = createOrcadBridgeSocketHandler(options, openChannel, maxChannels, onRefused)
  // Why noDelay: bridged orcad RPC carries keystroke echo.
  const server = createServer({ noDelay: true }, (socket) => void handler.accept(socket))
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
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => {
    if (!closing) {
      handler.dispose()
      closing = new Promise<void>((resolve) => server.close(() => resolve()))
    }
    return closing
  }
  return { entry, close, dispose: () => void close() }
}

function pipeSocketThroughBridge(
  socket: Socket,
  channel: RemoteCommandChannel,
  mode: OrcadStdioBridgeMode,
  connectionId: string,
  onRefused?: (channel: RemoteCommandChannel) => void,
  onOpenFailure?: () => void
): void {
  const decoder = new OrcadStdioBridgeDecoder(mode)
  let ready = false
  let reported = false
  const reportEarlyFailure = (): void => {
    if (!ready && !reported && !socket.destroyed) {
      reported = true
      onOpenFailure?.()
    }
  }
  // Refused dials close only their socket, matching forwarding-channel refusal.
  decoder.once('signal', (signal: OrcadStdioBridgeSignal) => {
    ready = signal === 'ready'
    if (!ready) {
      reportEarlyFailure()
      console.warn(`[ssh] orca stdio bridge refused by host for ${connectionId}: ${signal}`)
      socket.destroy()
      closeChannel(channel)
      if (signal === 'refused') {
        onRefused?.(channel)
      }
    }
  })
  decoder.on('error', (error) => {
    reportEarlyFailure()
    console.warn(`[ssh] orca stdio bridge decoder error for ${connectionId}`, error)
    socket.destroy()
    closeChannel(channel)
  })
  channel.once('end', reportEarlyFailure)
  channel.pipe(decoder).pipe(socket)
  if (mode === 'base64') {
    socket.pipe(new OrcadStdioBridgeBase64Encoder()).pipe(channel)
  } else {
    socket.pipe(channel)
  }
  channel.stderr.resume()
  channel.on('error', (error) => {
    reportEarlyFailure()
    console.warn(`[ssh] orca stdio bridge channel error for ${connectionId}`, error)
    socket.destroy()
  })
  channel.on('close', () => {
    reportEarlyFailure()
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
