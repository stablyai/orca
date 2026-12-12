import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

export async function readCodexAccountConfig(
  path: string
): Promise<Record<string, unknown> | null> {
  try {
    return parseToml(await readAgentAccessFile(path))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

// Both supported loaders look up the canonical directory before the lexical path, project root
// and shared Git root. Only a direct, explicit decision can prove this layer is disabled without
// inferring trust from another directory. Windows probes an ASCII-lowercased key first.
function disabledByUser(projects: unknown, directory: string): boolean {
  const key =
    process.platform === 'win32'
      ? directory.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
      : directory
  const entry = isRecord(projects) && Object.hasOwn(projects, key) ? projects[key] : undefined
  return isRecord(entry) && entry.trust_level === 'untrusted'
}

// A project's file store cannot prove an app-server's earlier auth cwd or managed cloud settings.
// Trust can also disable a nearer file override while an ancestor's non-file store still applies.
export async function projectMayOverrideStore(
  cwd: string,
  home: string,
  markers: unknown = ['.git'],
  userProjects?: unknown
): Promise<boolean> {
  if (
    !Array.isArray(markers) ||
    markers.some((name) => typeof name !== 'string' || /[/\\]/.test(name))
  ) {
    return true
  }
  const directories = [await realpath(cwd)]
  if (markers.length) {
    let legacyLength = 0
    let current = directories[0]
    search: while (true) {
      for (const marker of markers) {
        try {
          const path = join(current, marker)
          const metadata = await stat(path)
          // Older CLIs stop at an empty .git directory. Newer ones keep searching for
          // a checkout with HEAD. Include both ranges, even when there is no later marker.
          legacyLength ||= directories.length
          if (marker === '.git' && metadata.isDirectory()) {
            await stat(join(path, 'HEAD'))
          }
          break search
        } catch (error) {
          if (!isDefinitiveAbsence(error)) {
            throw error
          }
        }
      }
      if (dirname(current) === current) {
        directories.length = legacyLength || 1
        break
      }
      current = dirname(current)
      directories.push(current)
    }
  }
  const accountHome = await realpath(home)
  for (const dir of directories) {
    if (disabledByUser(userProjects, dir)) {
      continue
    }
    // Codex skips the account layer even when a project's .codex links to that home.
    const folder = await realpath(join(dir, '.codex')).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!folder || folder === accountHome) {
      continue
    }
    const project = await readCodexAccountConfig(join(folder, 'config.toml'))
    const store = project?.cli_auth_credentials_store
    if (store !== undefined && store !== 'file') {
      return true
    }
  }
  return false
}
