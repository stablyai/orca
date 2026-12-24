import path from 'node:path'
import { cliCommandsLookup } from '../../shell/command-resolution/node-cli-command-resolution'
import { runCliFsReadsAsync } from '../../shell/command-resolution/cli-fs-reads'

// Why: detection may precede shell-PATH hydration, but the fallback stays bounded. Its reads are
// async so a host's agent check never blocks the process it runs in.
export async function resolveCommandsInInstallDirs(
  commands: readonly string[],
  /** The PATH detection searched; defaults to this process's own. */
  pathEnv?: string,
  options?: { skipPathSearch?: boolean; useCachedCodexAppDirs?: boolean }
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>()
  if (commands.length === 0) {
    return resolved
  }
  try {
    const resolvedCommands = await runCliFsReadsAsync(
      cliCommandsLookup(commands, {
        ...(pathEnv === undefined ? {} : { pathEnv }),
        ...(options?.skipPathSearch ? { skipPathSearch: true } : {})
      }),
      options?.useCachedCodexAppDirs ? { useCachedCodexAppDirs: true } : undefined
    )
    for (const command of commands) {
      const candidate = resolvedCommands.get(command) ?? command
      if (path.isAbsolute(candidate)) {
        resolved.set(command, candidate)
      }
    }
  } catch {
    // Why: an unreadable install dir means "not found", never a thrown detection.
  }
  return resolved
}

export async function detectCommandsInInstallDirs(
  commands: readonly string[],
  pathEnv?: string,
  options?: { skipPathSearch?: boolean; useCachedCodexAppDirs?: boolean }
): Promise<Set<string>> {
  return new Set((await resolveCommandsInInstallDirs(commands, pathEnv, options)).keys())
}
