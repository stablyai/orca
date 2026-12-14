import { readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { codexProfileNameFromFileName } from '../../../../shared/agent-launch/startup/codex-profile'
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
  return fileNames
    .map(codexProfileNameFromFileName)
    .filter((name): name is string => name !== null)
    .sort()
}
