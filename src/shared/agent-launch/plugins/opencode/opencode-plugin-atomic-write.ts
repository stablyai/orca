import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { renameFileWithWindowsRetry } from '../../../file-write/windows-retry-file-operations'
import { isFileMissing } from '../../../errors/errno-code'

// Why: atomic rename on a dotfiles symlink replaces the link itself; resolving canonical target updates the real repo file.
export function resolveCanonicalPluginWritePath(pluginPath: string): string {
  const visited = new Set<string>()
  let current = pluginPath
  for (let depth = 0; depth <= 40; depth++) {
    let link: string | null
    try {
      link = lstatSync(current).isSymbolicLink() ? readlinkSync(current) : null
    } catch (error) {
      if (isFileMissing(error)) {
        return current
      }
      throw error
    }
    if (link === null) {
      if (depth > 0) {
        // Why: throws if the link still dangles, so an unrelated existing file is never overwritten.
        statSync(pluginPath)
      }
      return current
    }
    // Resolve existing symlinks via realpath; follow dangling readlink chains so atomic writes create the intended target without replacing the link.
    if (depth === 0) {
      try {
        return realpathSync.native(pluginPath)
      } catch (error) {
        if (!isFileMissing(error)) {
          throw error
        }
      }
    }
    if (visited.has(current)) {
      throw new Error(`Symbolic link loop detected resolving "${pluginPath}"`)
    }
    visited.add(current)
    // Why: the OS follows a link from its real folder, and `..` after a linked folder leaves that link's target.
    const segments = process.platform === 'win32' ? [link] : link.split('/')
    const name = segments.pop() ?? ''
    let folder = link.startsWith('/') ? '/' : dirname(current)
    for (const segment of ['.', ...segments]) {
      folder = join(folder, segment)
      try {
        folder = realpathSync.native(folder)
      } catch (error) {
        if (!isFileMissing(error)) {
          throw error
        }
      }
    }
    current = resolve(folder, name)
  }
  throw new Error(`Too many levels of symbolic links resolving "${pluginPath}"`)
}

/**
 * Sibling-temp rename prevents reloads from seeing partial or missing files.
 * Replaces an overlay link itself; never follows it into user configuration.
 * Pass `renameAttempts` 1 where a file locked on Windows must fail at once instead of blocking on retries.
 * `mode` replaces the target's permissions; without it they are kept.
 */
export function writeOverlayOpenCodePluginAtomically(
  targetPath: string,
  content: string,
  renameAttempts?: number,
  mode?: number
): void {
  const dir = dirname(targetPath)
  mkdirSync(dir, { recursive: true })
  let fileMode = mode
  try {
    fileMode ??= statSync(targetPath).mode & 0o777
  } catch {}
  const tmpPath = join(dir, `.${basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: fileMode })
    if (fileMode !== undefined) {
      chmodSync(tmpPath, fileMode)
    }
    renameFileWithWindowsRetry(tmpPath, targetPath, undefined, renameAttempts)
  } finally {
    try {
      rmSync(tmpPath, { force: true })
    } catch {}
  }
}

// Atomically replace the canonical target, preserving dotfile symlinks.
export function writeCanonicalOpenCodePluginAtomically(
  pluginPath: string,
  source: string,
  renameAttempts?: number,
  mode?: number
): void {
  const targetPath = resolveCanonicalPluginWritePath(pluginPath)
  writeOverlayOpenCodePluginAtomically(targetPath, source, renameAttempts, mode)
}
