import { createUnixSocketBindFallback } from '../../../daemon/endpoint/publication/unix-socket-bind-fallback'
import {
  UnixSocketTransport,
  type UnixSocketTransportOptions
} from '../transports/unix-socket-transport'

export async function startRuntimeSocketTransport(
  options: UnixSocketTransportOptions,
  onMessage: Parameters<UnixSocketTransport['onMessage']>[0]
): Promise<{ transport: UnixSocketTransport; endpoint: string }> {
  const start = async (endpoint: string): Promise<UnixSocketTransport> => {
    const transport = new UnixSocketTransport({ ...options, endpoint })
    transport.onMessage(onMessage)
    await transport.start()
    return transport
  }
  try {
    return { transport: await start(options.endpoint), endpoint: options.endpoint }
  } catch (error) {
    const fallback =
      options.kind === 'unix' ? await createUnixSocketBindFallback(options.endpoint, error) : null
    if (fallback === null) {
      throw error
    }
    return { transport: await start(fallback), endpoint: fallback }
  }
}
