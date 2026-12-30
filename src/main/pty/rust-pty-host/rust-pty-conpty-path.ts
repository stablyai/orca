import { access } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  installSiblingRequire,
  ORCA_APP_RESOURCES_PATH_ENV
} from '#shared/runtime/install-sibling-require'

const conptyDllCache = new Map<string, Promise<string | undefined>>()
let requireFromWire: NodeRequire | undefined

export function resolveBundledConptyDllPath(binaryPath: string): Promise<string | undefined> {
  if (process.platform !== 'win32') {
    return Promise.resolve(undefined)
  }
  const cached = conptyDllCache.get(binaryPath)
  if (cached !== undefined) {
    return cached
  }
  const pending = (async (): Promise<string | undefined> => {
    const binDir = dirname(binaryPath)
    const envResourcesPath = process.env[ORCA_APP_RESOURCES_PATH_ENV]?.trim()
    const resourcesPath =
      'resourcesPath' in process && typeof process.resourcesPath === 'string'
        ? process.resourcesPath
        : envResourcesPath && isAbsolute(envResourcesPath)
          ? envResourcesPath
          : undefined
    const candidates = [
      join(binDir, 'conpty', 'conpty.dll'),
      join(binDir, 'conpty.dll'),
      ...(resourcesPath
        ? [
            join(resourcesPath, 'node_modules/node-pty/build/Release/conpty/conpty.dll'),
            join(
              resourcesPath,
              'app.asar.unpacked/node_modules/node-pty/build/Release/conpty/conpty.dll'
            )
          ]
        : [])
    ]
    try {
      requireFromWire ??= installSiblingRequire(__filename)
      const pkgPath = requireFromWire.resolve('node-pty/package.json')
      candidates.push(join(dirname(pkgPath), 'build/Release/conpty/conpty.dll'))
    } catch {}
    for (const candidate of candidates) {
      try {
        await Promise.all([access(candidate), access(join(dirname(candidate), 'OpenConsole.exe'))])
        return candidate
      } catch {}
    }
    return undefined
  })()
  conptyDllCache.set(binaryPath, pending)
  return pending
}
