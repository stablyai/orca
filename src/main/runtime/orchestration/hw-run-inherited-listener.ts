import { once } from 'node:events'
import { createReadStream, fstat, type BigIntStats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import type { Server } from 'node:net'
import { dirname, isAbsolute, normalize } from 'node:path'
import { createInterface } from 'node:readline'

async function requireProtectedSocket(path: string): Promise<void> {
  if (!isAbsolute(path) || normalize(path) !== path || /[\r\n]/.test(path)) {
    throw new Error('HW-run requires a canonical socket path.')
  }
  for (let item = path; ; item = dirname(item)) {
    const info = await lstat(item)
    const trustedType =
      item === path
        ? info.isSocket() && info.nlink === 1 && (info.mode & 0o007) === 0
        : info.isDirectory() && (info.mode & 0o022) === 0
    if (info.uid !== 0 || !trustedType) {
      throw new Error('HW-run socket path is not administrator-controlled.')
    }
    if (dirname(item) === item) {
      return
    }
  }
}

async function requireBoundListener(fd: number, path: string): Promise<void> {
  const info = await new Promise<BigIntStats>((resolve, reject) => {
    fstat(fd, { bigint: true }, (error, stats) => (error ? reject(error) : resolve(stats)))
  })
  if (!info.isSocket()) {
    throw new Error('HW-run inherited descriptor is not a socket.')
  }
  const entries = createReadStream('/proc/net/unix', { encoding: 'utf8' })
  const lines = createInterface({ input: entries, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const entry = /^\S+\s+\S+\s+\S+\s+00010000\s+0001\s+01\s+(\d+) (.+)$/.exec(line)
      if (entry?.[1] === info.ino.toString() && entry[2] === path) {
        return
      }
    }
  } finally {
    lines.close()
    entries.destroy()
  }
  throw new Error('HW-run inherited descriptor does not match the configured listener.')
}

export async function listenOnInheritedHwRunSocket(
  server: Server,
  fd: number,
  path: string
): Promise<void> {
  // fd 0 is the listener when a service manager hands it over as stdin; the launcher passes that on.
  if (process.platform !== 'linux' || !process.getuid?.() || !Number.isSafeInteger(fd) || fd < 0) {
    throw new Error('HW-run requires a non-root Linux runtime and an inherited descriptor.')
  }
  await requireProtectedSocket(path)
  await requireBoundListener(fd, path)
  server.listen({ fd, exclusive: true })
  await once(server, 'listening')
}
