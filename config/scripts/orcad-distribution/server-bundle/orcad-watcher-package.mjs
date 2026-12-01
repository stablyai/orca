import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { x as extractTar } from 'tar'
import { SERVER_TARGETS } from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  lockedNpmArchiveIdentity,
  materializeLockedNpmArchive,
  parseLockedNpmPackages
} from '../../package-manager/lockfile-contracts/locked-npm-archive.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const require = createRequire(import.meta.url)
const archiveLimit = 16 * 1024 * 1024

// Fetch only these small release assets; ordinary installs remain host-only.
export async function materializeWatcherPackage(target) {
  if (!SERVER_TARGETS.includes(target)) {
    throw new Error(`Unsupported watcher target: ${target}`)
  }
  const { version } = require('@parcel/watcher/package.json')
  const packages = parseLockedNpmPackages(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'))
  const archive = lockedNpmArchiveIdentity(packages, `@parcel/watcher-${target}`, version)
  const cache = join(root, 'out', '.orcad-watchers', version, target)
  const archivePath = join(cache, 'package.tgz')
  await materializeLockedNpmArchive({ archivePath, ...archive, sizeLimit: archiveLimit })
  await extractTar({
    file: archivePath,
    cwd: cache,
    strict: true,
    filter: (path, entry) => path === 'package/watcher.node' && entry.type === 'File'
  })
  return join(cache, 'package', 'watcher.node')
}
