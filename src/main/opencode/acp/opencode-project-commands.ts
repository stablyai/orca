import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import { openDirectory } from '../../../shared/open-directory'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'

const MAX_ENTRIES = 1_000
const MAX_FOLDERS = 32
const COMMAND_SEGMENT = /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*$/u

async function isDirectory(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isDirectory() ?? false
}

// OpenCode 1.x can't delete a probe session. Only offer filenames until the agent reports its list.
export async function openCodeProjectCommands(
  cwd: string,
  env: Readonly<Record<string, string>>,
  signal: AbortSignal
): Promise<AgentSessionSlashCommand[] | undefined> {
  signal.throwIfAborted()
  const disabled = readEnvironmentVariable(env, 'OPENCODE_DISABLE_PROJECT_CONFIG')
  if (disabled && /^(true|1)$/i.test(disabled.trim())) {
    return undefined
  }
  const root = join(cwd, '.opencode')
  if (!(await isDirectory(root))) {
    return undefined
  }
  const names = new Set<string>()
  const folders = ['commands', 'command'].map((dir) => ({ path: join(root, dir), prefix: '' }))
  let remaining = MAX_ENTRIES
  for (const { path, prefix } of folders) {
    signal.throwIfAborted()
    if (!remaining) {
      break
    }
    if (!(await isDirectory(path))) {
      continue
    }
    try {
      const directory = await openDirectory(path)
      for await (const entry of directory) {
        signal.throwIfAborted()
        if (
          entry.isDirectory() &&
          folders.length < MAX_FOLDERS &&
          COMMAND_SEGMENT.test(entry.name)
        ) {
          folders.push({ path: join(path, entry.name), prefix: `${prefix}${entry.name}/` })
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          const name = entry.name.slice(0, -3)
          if (COMMAND_SEGMENT.test(name)) {
            names.add(prefix + name)
          }
        }
        if (--remaining === 0) {
          break
        }
      }
    } catch {
      signal.throwIfAborted()
    }
  }
  return names.size ? [...names].sort().map((name) => ({ name, kind: 'command' })) : undefined
}
