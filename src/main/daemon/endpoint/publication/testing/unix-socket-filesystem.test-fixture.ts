import { Server } from 'node:net'
import { dirname } from 'node:path'
import { vi } from 'vitest'

/** CPFS refuses AF_UNIX bind but still supports ordinary files and symlinks (#63885). */
export function refuseUnixSocketsIn(directory: string): void {
  const listen = Server.prototype.listen
  vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args) {
    const endpoint = args[0]
    if (typeof endpoint === 'string' && dirname(endpoint) === directory) {
      queueMicrotask(() =>
        this.emit(
          'error',
          Object.assign(new Error('Filesystem does not support Unix sockets'), {
            code: 'ENOTSUP',
            syscall: 'listen',
            address: endpoint
          })
        )
      )
      return this
    }
    return listen.apply(this, args)
  })
}
