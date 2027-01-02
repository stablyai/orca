import { homedir } from 'node:os'
import { basename, join, type posix } from 'node:path'
import type {
  SkillDiscoverySource,
  SkillProvider,
  SkillSourceKind
} from '../../../shared/skills/discovery/skills'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  SKILL_INSTALL_PROVIDERS,
  type SkillInstallProviderId
} from '../../../shared/skills/installation/skill-install-providers'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import { isSkillFolderOwnerOthersRead } from '../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { stablePathId } from './skill-discovery-classification'
import { resolveXdgAppConfigDirectory } from '../../../shared/agent-launch/environment/xdg-app-config-directory'
import {
  resolveDefaultHermesSkillsRoot,
  resolveEnvironmentHomeSkillsRoot,
  resolveEnvironmentSkillProviderRoots,
  resolveHomeSkillFolderRoot,
  resolveOpenCodeSkillsRoots,
  resolveQwenCodeSkillsRoot
} from '../providers/skill-provider-runtime-roots'

export type SkillScanRoot = Omit<SkillDiscoverySource, 'exists' | 'skippedReason'>
type SkillDiscoveryPathApi = Pick<typeof posix, 'basename' | 'join'>

function source(
  id: string,
  label: string,
  path: string,
  sourceKind: SkillSourceKind,
  providers: SkillProvider[],
  owner: AgentType | null
): SkillScanRoot {
  return { id, label, path, sourceKind, providers, owner }
}

// Why: Claude has its own SkillProvider tag; every other agent shares agent-skills.
function skillProvidersFor(id: SkillInstallProviderId): SkillProvider[] {
  return id === 'claude' ? ['claude'] : ['agent-skills']
}

function providerHomeSources(
  home: string,
  pathApi: SkillDiscoveryPathApi,
  overrides: SkillProviderRootOverrides,
  keepsDefaultHomes: boolean
): SkillScanRoot[] {
  return SKILL_INSTALL_PROVIDERS.flatMap((provider) => {
    if (!provider.globalSegments) {
      return []
    }
    const id = `home-${provider.id}`
    const label = `${provider.displayName} home`
    const providers = skillProvidersFor(provider.id)
    const defaultPath = pathApi.join(home, ...provider.globalSegments)
    const relocated = overrides[provider.id]
    if (!relocated || relocated === defaultPath) {
      return [source(id, label, defaultPath, 'home', providers, provider.id)]
    }
    if (!keepsDefaultHomes || !isSkillFolderOwnerOthersRead(provider.id)) {
      return [source(id, label, relocated, 'home', providers, provider.id)]
    }
    // Agents that read this owner's folders join them to the user's home, whatever its override says.
    return [
      { ...source(id, label, relocated, 'home', providers, provider.id), readers: 'owner' },
      {
        ...source(
          `${id}-default`,
          `${label} (default)`,
          defaultPath,
          'home',
          providers,
          provider.id
        ),
        readers: 'borrowers'
      }
    ]
  })
}

function providerRepoSources(
  repoPath: string,
  repoLabel: string,
  pathApi: SkillDiscoveryPathApi
): SkillScanRoot[] {
  return SKILL_INSTALL_PROVIDERS.flatMap((provider) => {
    const segments = provider.workspaceSegments
    if (!segments) {
      return []
    }
    return [
      source(
        `repo-${provider.id}-${stablePathId(repoPath)}`,
        `${repoLabel} ${segments[0]}`,
        pathApi.join(repoPath, ...segments),
        'repo',
        skillProvidersFor(provider.id),
        provider.id
      )
    ]
  })
}

// Home folders these agents also read; they install into the canonical `~/.agents/skills` root.
const HOME_SKILL_FOLDERS: readonly (readonly [AgentType, string, readonly string[]])[] = [
  ['gemini', 'Gemini CLI home', ['.gemini', 'skills']],
  ['droid', 'Droid home', ['.factory', 'skills']],
  ['pi', 'Pi home', ['.pi', 'agent', 'skills']],
  ['omp', 'OMP home', ['.omp', 'agent', 'skills']],
  ['qoder', 'Qoder home', ['.qoder', 'skills']],
  ['qoder-cn', 'Qoder CN home', ['.qoder-cn', 'skills']],
  ['prime-agent', 'Prime Agent home', ['.prime', 'agent', 'skills']],
  ['copilot', 'Copilot home', ['.copilot', 'skills']],
  ['dsh', 'DSH home', ['.dsh', 'skills']]
]

// Project folders these agents also read; they install into the canonical `.agents/skills` root.
const PROJECT_SKILL_FOLDERS: readonly (readonly [AgentType, string, SkillProvider[]])[] = [
  ['codex', '.codex', ['codex']],
  ['cursor', '.cursor', ['agent-skills']],
  ['droid', '.factory', ['agent-skills']],
  ['copilot', '.github', ['agent-skills']],
  ['qoder', '.qoder', ['agent-skills']],
  ['opencode', '.opencode', ['agent-skills']],
  ['prime-agent', '.prime/agent', ['agent-skills']],
  ['pi', '.pi', ['agent-skills']],
  ['omp', '.omp', ['agent-skills']],
  ['dsh', '.dsh', ['agent-skills']],
  ['qwen-code', '.qwen', ['agent-skills']]
]

export function buildSkillDiscoverySources(
  args: {
    homeDir?: string
    cwd?: string
    repos?: Repo[]
    includeCwd?: boolean
    /** Materialized member checkouts from the current multi-repo TaskFolder. */
    taskFolderRepoPaths?: readonly string[]
    pathApi?: SkillDiscoveryPathApi
    providerRootOverrides?: SkillProviderRootOverrides
    /** A bot home's linked-project skills folder, which every chat of that bot loads. */
    linkedSkillsFolder?: string
  } = {}
): SkillScanRoot[] {
  const pathApi = args.pathApi ?? { basename, join }
  const home = args.homeDir ?? homedir()
  const cwd = args.cwd ?? process.cwd()
  const providerRootOverrides =
    args.providerRootOverrides ?? (args.pathApi ? {} : resolveEnvironmentSkillProviderRoots())
  // Read host env overrides only on this process's host; a custom path adapter describes another host with POSIX defaults.
  const hermesSkillsRoot = args.pathApi
    ? pathApi.join(home, '.hermes', 'skills')
    : (resolveEnvironmentHomeSkillsRoot('HERMES_HOME') ??
      resolveDefaultHermesSkillsRoot({ homeDir: home }))
  const qwenCodeSkillsRoot = args.pathApi
    ? pathApi.join(home, '.qwen', 'skills')
    : resolveQwenCodeSkillsRoot(home)
  const openCodeSkillsRoots = args.pathApi
    ? [pathApi.join(home, '.config', 'opencode', 'skills')]
    : resolveOpenCodeSkillsRoots(home)
  const museSkillsRoot = args.pathApi
    ? pathApi.join(home, '.config', 'muse', 'skills')
    : join(
        resolveXdgAppConfigDirectory(
          { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME },
          home,
          'muse'
        ),
        'skills'
      )
  const roots: SkillScanRoot[] = [
    // Why: Codex reads `.agents/skills` today; this legacy home still holds older installs.
    source(
      'home-codex',
      'Codex home',
      pathApi.join(home, '.codex', 'skills'),
      'home',
      ['codex'],
      'codex'
    ),
    source(
      'home-agents',
      'Agent skills home',
      pathApi.join(home, '.agents', 'skills'),
      'home',
      ['agent-skills'],
      null
    ),
    source(
      'codex-plugin-cache',
      'Codex plugin cache',
      pathApi.join(home, '.codex', 'plugins', 'cache'),
      'plugin',
      ['codex', 'agent-skills'],
      'codex'
    ),
    // Provider home roots also receive global npx installs; canonical roots alone miss them.
    // WSL walks each root in the guest, where a relocated home linked to the default one cannot be
    // folded into one scan, so it keeps the relocated root alone.
    ...providerHomeSources(home, pathApi, providerRootOverrides, !args.pathApi),
    ...HOME_SKILL_FOLDERS.map(([owner, label, segments]) =>
      source(
        `home-${owner}`,
        label,
        args.pathApi
          ? pathApi.join(home, ...segments)
          : resolveHomeSkillFolderRoot(owner, home, segments),
        'home',
        ['agent-skills'],
        owner
      )
    ),
    source(
      'home-qwen-code',
      'Qwen Code home',
      qwenCodeSkillsRoot,
      'home',
      ['agent-skills'],
      'qwen-code'
    ),
    source('home-muse', 'Muse home', museSkillsRoot, 'home', ['agent-skills'], 'muse'),
    ...openCodeSkillsRoots.map((path, index) =>
      source(
        index === 0 ? 'home-opencode' : 'home-opencode-config-dir',
        'OpenCode home',
        path,
        'home',
        ['agent-skills'],
        'opencode'
      )
    ),
    source('home-hermes', 'Hermes home', hermesSkillsRoot, 'home', ['agent-skills'], 'hermes'),
    // Cursor writes its own built-in skills here; they cannot be deleted like a user's.
    source(
      'home-cursor-builtin',
      'Cursor',
      pathApi.join(home, '.cursor', 'skills-cursor'),
      'bundled',
      ['agent-skills'],
      'cursor'
    ),
    // Why: Antigravity also reads its CLI's skill folder beside the `config/skills` install root.
    source(
      'home-antigravity-cli',
      'Antigravity CLI home',
      pathApi.join(home, '.gemini', 'antigravity-cli', 'skills'),
      'home',
      ['agent-skills'],
      'antigravity'
    )
  ]

  const projectPaths = new Set<string>()
  for (const repo of args.repos ?? []) {
    // Why: runtime-owned repos can have no legacy connectionId while their
    // paths are meaningful only on a remote host.
    if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    projectPaths.add(repo.path)
  }
  if (args.includeCwd !== false) {
    projectPaths.add(cwd)
  }
  for (const repoPath of args.taskFolderRepoPaths ?? []) {
    projectPaths.add(repoPath)
  }

  for (const repoPath of projectPaths) {
    const label = `Repo ${pathApi.basename(repoPath)}`
    roots.push(
      source(
        `repo-agents-${stablePathId(repoPath)}`,
        `${label} .agents`,
        pathApi.join(repoPath, '.agents', 'skills'),
        'repo',
        ['agent-skills'],
        null
      ),
      ...providerRepoSources(repoPath, label, pathApi),
      ...PROJECT_SKILL_FOLDERS.map(([owner, folder, providers]) =>
        source(
          `repo-${owner}-${stablePathId(repoPath)}`,
          `${label} ${folder}`,
          pathApi.join(repoPath, folder, 'skills'),
          'repo',
          providers,
          owner
        )
      )
    )
  }
  if (args.linkedSkillsFolder) {
    roots.push(...linkedSkillsFolderSources(args.linkedSkillsFolder, pathApi))
  }

  return roots
}

// Same links in both: Claude loads .claude/skills as an added directory, every other agent skills/.
function linkedSkillsFolderSources(
  folder: string,
  pathApi: SkillDiscoveryPathApi
): SkillScanRoot[] {
  const id = stablePathId(folder)
  return [
    source(
      `linked-claude-${id}`,
      'Linked projects',
      pathApi.join(folder, '.claude', 'skills'),
      'repo',
      ['claude'],
      'claude'
    ),
    source(
      `linked-agents-${id}`,
      'Linked projects',
      pathApi.join(folder, 'skills'),
      'repo',
      ['codex', 'agent-skills'],
      null
    )
  ]
}
