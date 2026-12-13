import { symlink } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import type { DaemonEndpointLifecycle } from '../endpoint/publication/daemon-endpoint-lifecycle'
import { createUnixSocketBindFallback } from '../endpoint/publication/unix-socket-bind-fallback'
import type { DaemonFileLog } from '../observability/daemon-file-log'

export function listenAndPublishDaemonEndpoint(
  options: { endpoint: DaemonEndpointLifecycle; log: DaemonFileLog },
  handleConnection: (socket: Socket) => void
): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(handleConnection)
    const requestedBindPath = options.endpoint.bindPath()
    let bindPath = requestedBindPath
    let ownedPublicationPath: string | null = null
    let settled = false
    let failedError: unknown = null
    let publishing = false
    let fallbackAttempted = false
    const settle = (err?: unknown): void => {
      if (!settled) {
        settled = true
        if (err) {
          reject(err)
        } else {
          resolve(server)
        }
      }
    }
    const failBind = (err: unknown): void => {
      // libuv owns only the actual private bind path, never the canonical symlink.
      server.close()
      if (ownedPublicationPath !== null) {
        options.endpoint.abandonBindPath(ownedPublicationPath)
      }
      settle(err)
    }
    const onListening = async (): Promise<void> => {
      if (failedError !== null) {
        failBind(failedError)
        return
      }
      options.endpoint.secureBindPath(bindPath)
      publishing = true
      try {
        if (bindPath !== requestedBindPath) {
          // Publish within the original directory so old clients keep the same canonical path.
          await symlink(bindPath, requestedBindPath)
        }
        ownedPublicationPath = requestedBindPath
      } catch (error) {
        failBind(failedError ?? error)
        return
      }
      if (failedError !== null) {
        failBind(failedError)
        return
      }
      options.endpoint
        .publish(ownedPublicationPath, {
          isCancelled: () => failedError !== null,
          ...(bindPath !== requestedBindPath ? { symlinkTarget: bindPath } : {})
        })
        .then(
          () => (failedError !== null ? failBind(failedError) : settle()),
          (error: unknown) => failBind(failedError ?? error)
        )
    }
    server.on('error', async (error: Error) => {
      if (settled) {
        options.log.log('server-error', { message: error.message })
        console.warn(`[daemon] Socket server error: ${error.message}`)
        return
      }
      if (!publishing && !fallbackAttempted) {
        fallbackAttempted = true
        try {
          const fallback = await createUnixSocketBindFallback(bindPath, error)
          if (settled) {
            return
          }
          if (fallback !== null) {
            bindPath = fallback
            server.listen(bindPath)
            return
          }
        } catch (fallbackError) {
          settle(fallbackError)
          return
        }
      }
      failedError ??= error
      // Wait for publication to observe cancellation before restoring a previous rebind target.
      if (!publishing) {
        settle(error)
      }
    })
    server.once('listening', onListening)
    server.listen(bindPath)
  })
}
