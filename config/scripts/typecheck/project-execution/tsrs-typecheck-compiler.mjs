import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'

// A concurrent typecheck under a previous tsrs version may still be reading its cache.
const STALE_TSRS_CACHE_AFTER_MS = 30 * 60_000

export function tsrsTypecheckCacheParent(root) {
  return join(root, '.cache', 'typecheck', 'tsrs')
}

export function pruneStaleTsrsCaches(parent, keep, now = Date.now()) {
  let names
  try {
    names = readdirSync(parent)
  } catch {
    return
  }
  for (const name of names) {
    if (name === keep) {
      continue
    }
    const path = join(parent, name)
    try {
      if (now - statSync(path).mtimeMs > STALE_TSRS_CACHE_AFTER_MS) {
        rmSync(path, { recursive: true, force: true, maxRetries: 3 })
      }
    } catch {}
  }
}

export function supportsTsrs(platform = process.platform, arch = process.arch) {
  return (
    (platform === 'darwin' && arch === 'arm64') ||
    (platform === 'linux' && (arch === 'arm64' || arch === 'x64'))
  )
}

export function resolveTsrsLauncher(root, command = 'tsrs') {
  let manifestPath
  try {
    manifestPath = createRequire(join(root, 'package.json')).resolve('tsrs/package.json')
  } catch (cause) {
    throw new Error('Local tsrs compiler is missing; run pnpm install, or pass --compiler=bun.', {
      cause
    })
  }
  const { bin, version } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  return { launcher: join(dirname(manifestPath), bin[command]), version }
}

export function resolveTsrsTypecheckCommand(config, root) {
  const { launcher, version } = resolveTsrsLauncher(root)
  const project = relative(root, resolve(root, config))
  const identity = createHash('sha256').update(project).digest('hex').slice(0, 12)
  const cacheParent = tsrsTypecheckCacheParent(root)
  pruneStaleTsrsCaches(cacheParent, version)
  const cacheDirectory = join(cacheParent, version)
  mkdirSync(cacheDirectory, { recursive: true })
  try {
    const now = new Date()
    utimesSync(cacheDirectory, now, now)
  } catch {}
  return {
    program: process.execPath,
    args: [
      launcher,
      '--fast',
      '--noEmit',
      '-p',
      config,
      '--composite',
      'false',
      '--incremental',
      'true',
      '--tsBuildInfoFile',
      join(cacheDirectory, `${basename(config, '.json')}-${identity}.tsbuildinfo`)
    ],
    cwd: root
  }
}
