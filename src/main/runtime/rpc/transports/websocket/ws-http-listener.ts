import type { Server } from 'node:http'
import { assertPortNotShadowingListener } from './shadowed-port-probe'

export async function listenWebSocketHttpServer(
  server: Server,
  host: string,
  port: number,
  inheritedFd?: number
): Promise<void> {
  if (inheritedFd === undefined) {
    await assertPortNotShadowingListener(host, port)
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    const listening = (): void => {
      server.off('error', reject)
      resolve()
    }
    if (inheritedFd === undefined) {
      server.listen(port, host, listening)
    } else {
      server.listen({ fd: inheritedFd }, listening)
    }
  })

  if (inheritedFd !== undefined) {
    const address = server.address()
    if (
      !address ||
      typeof address === 'string' ||
      address.family !== 'IPv4' ||
      address.address !== host ||
      address.port !== port
    ) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      throw new Error(`Inherited WebSocket listener does not match ${host}:${port}`)
    }
  }
}
