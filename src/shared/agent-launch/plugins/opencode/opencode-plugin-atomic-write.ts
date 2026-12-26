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
  try {
    const stat = lstatSync(pluginPath)
    if (!stat.isSymbolicLink()) {
      return pluginPath
    }
  } catch (error) {
    if (isFileMissing(error)) {
      return pluginPath
    }
    throw error
  }

  // Resolve existing symlinks via realpath; follow dangling readlink chains so atomic writes create the intended target without replacing the link.
  try {
    return realpathSync.native(pluginPath)
  } catch (error) {
    if (!isFileMissing(error)) {
      throw error
    }
  }

  const visited = new Set<string>([pluginPath])
  let current = pluginPath
  for (let depth = 0; depth < 40; depth++) {
    try {
      const link = readlinkSync(current)
      // Why: the OS follows a relative link from the link's real folder.
      current = resolve(realpathSync.native(dirname(current)), link)
      if (visited.has(current)) {
        throw new Error(`Symbolic link loop detected resolving "${pluginPath}"`)
      }
      visited.add(current)
      const nextStat = lstatSync(current)
      if (!nextStat.isSymbolicLink()) {
        return current
      }
    } catch (error) {
      if (isFileMissing(error)) {
        return current
      }
      throw error
    }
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
