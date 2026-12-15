import { readdirSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  codexProfileMissingMessage,
  codexProfileNameFromFileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import { observe } from '../codex-path-observation'
import { syncSystemCodexRulesIntoManagedHome } from './codex-managed-home-rules'

/** `--profile <name>` reads `<name>.config.toml` from CODEX_HOME, so a managed home links ~/.codex's.
 *  The target's names count too, so a profile deleted from ~/.codex loses its owned link. */
export function syncCodexProfilesAndRules(
  systemHomePath: string,
  targetHome: string,
  link: (systemHomePath: string, targetHome: string, entryName: string) => void
): void {
  const names = new Set<string>()
  for (const homePath of [systemHomePath, targetHome]) {
    const listing = observe(() => readdirSync(homePath))
    for (const fileName of listing.kind === 'present' ? listing.value : []) {
      if (isCodexProfileFile(fileName)) {
        names.add(fileName)
      }
    }
  }
  for (const fileName of names) {
    link(systemHomePath, targetHome, fileName)
  }
  syncSystemCodexRulesIntoManagedHome(systemHomePath, targetHome)
}

export function isCodexProfileFile(fileName: string): boolean {
  return codexProfileNameFromFileName(fileName) !== null
}

/** The profiles `codex --profile` can start from this Codex home, sorted; none when unreadable. */
export async function listCodexProfileNames(homePath: string): Promise<string[]> {
  const fileNames = await readdir(homePath).catch(() => [])
  const names = await Promise.all(
    fileNames.map(async (fileName) => {
      const name = codexProfileNameFromFileName(fileName)
      // stat follows links: a dangling link or a folder would only be refused at launch.
      const entry = name ? await stat(join(homePath, fileName)).catch(() => null) : null
      return entry?.isFile() ? name : null
    })
  )
  return names.filter((name): name is string => name !== null).sort()
}

/** Refuses a profile path that is not a regular file. It checks with stat, so a FIFO is never opened
 *  and a read cannot wait for a writer. stat follows links, so a linked profile needs its source. */
export async function assertCodexProfileFile(profile: string, file: string): Promise<void> {
  const entry = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return null
    }
    throw new Error(codexProfileUnreadableMessage(profile, file, error))
  })
  if (!entry?.isFile()) {
    throw new Error(codexProfileMissingMessage(profile, file))
  }
}

export function codexProfileUnreadableMessage(
  profile: string,
  file: string,
  error: NodeJS.ErrnoException
): string {
  return `Codex profile "${profile}" could not be read: ${file} (${error.code ?? error.message}). Orca did not start Codex.`
}
