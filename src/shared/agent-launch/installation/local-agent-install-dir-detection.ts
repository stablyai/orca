import path from 'node:path'
import { cliCommandsLookup } from '../../shell/command-resolution/node-cli-command-resolution'
import {
  runCliFsReadsAsync,
  type SilentFolderGuard
} from '../../shell/command-resolution/cli-fs-reads'

// Why: detection may precede shell-PATH hydration, but the fallback stays bounded. Its reads are
// async so a host's agent check never blocks the process it runs in.
export async function detectCommandsInInstallDirs(
  commands: readonly string[],
  /** The PATH detection searched; defaults to this process's own. */
  pathEnv?: string,
  options?: {
    skipPathSearch?: boolean
    useCachedCodexAppDirs?: boolean
    silentFolders?: SilentFolderGuard
  }
): Promise<Set<string>> {
  if (commands.length === 0) {
    return new Set()
  }
  try {
    const resolvedCommands = await runCliFsReadsAsync(
      cliCommandsLookup(commands, {
        ...(pathEnv === undefined ? {} : { pathEnv }),
        ...(options?.skipPathSearch ? { skipPathSearch: true } : {})
      }),
      {
        silentFolders: options?.silentFolders,
        ...(options?.useCachedCodexAppDirs ? { useCachedCodexAppDirs: true } : {})
      }
    )
    return new Set(
      commands.filter((command) => path.isAbsolute(resolvedCommands.get(command) ?? command))
    )
  } catch {
    return new Set()
  }
}
