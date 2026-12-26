import { homedir } from 'node:os'
import path, { join, type posix, resolve } from 'node:path'
import { isSkillFolderOwnerOthersRead } from '../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import type { SkillDiscoverySource } from '../../../shared/skills/discovery/skills'
import { isUsableProviderHome, normalizedRoot } from './skill-provider-runtime-roots'

type CodexScanRoot = Omit<SkillDiscoverySource, 'exists' | 'skippedReason'>

const codexRoot = (rootPath: string, readers?: 'owner' | 'borrowers'): CodexScanRoot => ({
  id: readers === 'borrowers' ? 'home-codex-default' : 'home-codex',
  label: readers === 'borrowers' ? 'Codex home (default)' : 'Codex home',
  path: rootPath,
  sourceKind: 'home',
  providers: ['codex'],
  owner: 'codex',
  ...(readers && { readers })
})

/** Resolve Codex's home and plugin-cache roots, honoring CODEX_HOME on this host without inherited Orca managed homes. */
export function resolveCodexSkillRoots(
  homeDir = homedir(),
  pathApi?: Pick<typeof posix, 'join'>
): { homeSources: CodexScanRoot[]; pluginCacheRoot: string } {
  const joinPath = pathApi?.join ?? join
  const defaultHome = joinPath(homeDir, '.codex')
  const same = (a: string, b: string) =>
    process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  const read = (k: string) =>
    pathApi ? null : normalizedRoot(readEnvironmentVariable(process.env, k))
  const [candidate, managed] = [read('CODEX_HOME'), read('ORCA_CODEX_HOME')]
  const codexHome =
    candidate &&
    isUsableProviderHome(candidate, resolve(homeDir), path) &&
    !same(candidate, resolve(defaultHome)) &&
    !(managed && same(candidate, managed))
      ? candidate
      : defaultHome
  const skills = joinPath(codexHome, 'skills')
  const homeSources =
    codexHome !== defaultHome && isSkillFolderOwnerOthersRead('codex')
      ? [codexRoot(skills, 'owner'), codexRoot(joinPath(defaultHome, 'skills'), 'borrowers')]
      : [codexRoot(skills)]
  return { homeSources, pluginCacheRoot: joinPath(codexHome, 'plugins', 'cache') }
}
