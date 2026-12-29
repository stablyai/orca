import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import Module from 'node:module'
import { join } from 'node:path'
import { ORCAD_SERVER_LATE_FILENAMES } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'

export type OrcadServerFileHashes = Record<string, string>

type CommonJsLoader = {
  _resolveFilename: (request: string, parent: unknown, ...rest: unknown[]) => string
  _extensions: Record<string, (module: CompilableModule, filename: string) => void>
}
type CompilableModule = { _compile: (source: string, filename: string) => void }

function readAll(descriptor: number): Buffer {
  const source = Buffer.allocUnsafe(fstatSync(descriptor).size)
  let read = 0
  while (read < source.length) {
    const count = readSync(descriptor, source, read, source.length - read, read)
    if (count === 0) {
      break
    }
    read += count
  }
  return source.subarray(0, read)
}

const matches = (source: Buffer, sha256: string): boolean =>
  createHash('sha256').update(source).digest('hex') === sha256

/** True when every file has the bytes of this build; files that load later then stay open for `require`. */
export function holdOrcadServerFiles(directory: string, hashes: OrcadServerFileHashes): boolean {
  const held = new Map<string, { descriptor: number; sha256: string }>()
  for (const [filename, sha256] of Object.entries(hashes)) {
    const path = join(directory, filename)
    const descriptor = openSync(path, 'r')
    if (!matches(readAll(descriptor), sha256)) {
      return false
    }
    if ((ORCAD_SERVER_LATE_FILENAMES as readonly string[]).includes(filename)) {
      held.set(path, { descriptor, sha256 })
    } else {
      closeSync(descriptor)
    }
  }
  loadHeldFiles(directory, held)
  return true
}

/** An update or repair may replace the slot's files while this server runs; it must keep loading its own. */
function loadHeldFiles(
  directory: string,
  held: ReadonlyMap<string, { descriptor: number; sha256: string }>
): void {
  const loader = Module as unknown as CommonJsLoader
  const resolveFilename = loader._resolveFilename
  loader._resolveFilename = (request, parent, ...rest) => {
    const path = join(directory, request)
    return held.has(path) ? path : resolveFilename(request, parent, ...rest)
  }
  const loadScript = loader._extensions['.js']
  loader._extensions['.js'] = (module, filename) => {
    const file = held.get(filename)
    if (!file) {
      loadScript(module, filename)
      return
    }
    const source = readAll(file.descriptor)
    if (!matches(source, file.sha256)) {
      throw new Error(
        `Orca's server files changed while it was running (${filename}). Restart the server.`
      )
    }
    module._compile(source.toString('latin1'), filename)
    const note = (what: string) =>
      process.stderr.write(`[late] ${process.uptime().toFixed(1)} ${what}\n`)
    note(`FILE ${filename.split(/[\\/]/).pop()}`)
    const lab = module as unknown as { exports: object }
    const seen = new Set<PropertyKey>()
    lab.exports = new Proxy(lab.exports, {
      get(target, key) {
        if (!seen.has(key)) {
          seen.add(key)
          note(`${filename.split(/[\\/-]/).pop()} ${String(key)}`)
        }
        return Reflect.get(target, key)
      }
    })
  }
}
