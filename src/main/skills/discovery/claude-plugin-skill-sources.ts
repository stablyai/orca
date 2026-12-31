import { basename, dirname, isAbsolute, join, relative, sep, type posix } from 'node:path'
import { stablePathId } from './skill-discovery-classification'
import type { SkillScanRoot } from './skill-discovery-sources'
import { readPluginMetadataFile, safePluginLabel } from './plugin-skill-metadata'
import { parseJsonObject } from '#shared/workspace-setup/setup-script-import-parsers'
import { skillSourceLabel } from '#shared/host-copy/host-copy'
import { resolveGitCommonDirectory } from '#shared/git/metadata/git-common-directory'

export type SkillDiscoveryPathApi = Pick<
  typeof posix,
  'basename' | 'isAbsolute' | 'join' | 'relative' | 'sep'
>

export type ClaudePluginMetadata = {
  installedPlugins: string | null
  settings: (string | null)[]
}

type ClaudePluginInstall = {
  scope: 'user' | 'project' | 'local'
  installPath: string
  projectPath?: string
  installedAt?: string
  lastUpdated?: string
}

const defaultPathApi: SkillDiscoveryPathApi = { basename, isAbsolute, join, relative, sep }

/** Claude keeps plugins and settings beside its skills folder, so a relocated skills root names its config dir. */
export function resolveClaudeConfigDir(
  homeDir: string,
  claudeSkillsRoot: string | undefined,
  pathApi: Pick<typeof posix, 'dirname' | 'join'> = { dirname, join }
): string {
  return claudeSkillsRoot ? pathApi.dirname(claudeSkillsRoot) : pathApi.join(homeDir, '.claude')
}

export function getClaudePluginMetadataPaths(
  claudeConfigDir: string,
  cwd?: string,
  pathApi: SkillDiscoveryPathApi = defaultPathApi,
  mainRepoPath?: string
): { installedPlugins: string; settings: string[] } {
  return {
    installedPlugins: pathApi.join(claudeConfigDir, 'plugins', 'installed_plugins.json'),
    // Claude merges user, project, then local settings; a linked worktree's main repo local settings win last.
    settings: [
      pathApi.join(claudeConfigDir, 'settings.json'),
      ...(cwd
        ? [
            pathApi.join(cwd, '.claude', 'settings.json'),
            pathApi.join(cwd, '.claude', 'settings.local.json')
          ]
        : []),
      ...(mainRepoPath && mainRepoPath !== cwd
        ? [pathApi.join(mainRepoPath, '.claude', 'settings.local.json')]
        : [])
    ]
  }
}

/** Claude anchors a linked worktree's project and local plugin installs at its main repository. */
async function resolveWorktreeMainRepoPath(
  cwd: string | undefined,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (!cwd) {
    return undefined
  }
  const commonDir = await resolveGitCommonDirectory(cwd, { signal }).catch(() => {
    signal?.throwIfAborted()
    return null
  })
  if (!commonDir || basename(commonDir) !== '.git') {
    return undefined
  }
  const mainRepoPath = dirname(commonDir)
  return mainRepoPath === cwd ? undefined : mainRepoPath
}

function readEnabledPlugins(settingsContents: readonly (string | null)[]): Map<string, boolean> {
  const enabled = new Map<string, boolean>()
  for (const content of settingsContents) {
    const settings = parseJsonObject(content)
    const configured = settings?.enabledPlugins
    if (!configured || typeof configured !== 'object' || Array.isArray(configured)) {
      continue
    }
    for (const [pluginId, value] of Object.entries(configured)) {
      if (typeof value === 'boolean') {
        enabled.set(pluginId, value)
      }
    }
  }
  return enabled
}

function parseInstall(value: unknown): ClaudePluginInstall | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if (
    (record.scope !== 'user' && record.scope !== 'project' && record.scope !== 'local') ||
    typeof record.installPath !== 'string'
  ) {
    return null
  }
  return {
    scope: record.scope,
    installPath: record.installPath,
    ...(typeof record.projectPath === 'string' ? { projectPath: record.projectPath } : {}),
    ...(typeof record.installedAt === 'string' ? { installedAt: record.installedAt } : {}),
    ...(typeof record.lastUpdated === 'string' ? { lastUpdated: record.lastUpdated } : {})
  }
}

function isProjectInstallApplicable(
  install: ClaudePluginInstall,
  cwd: string | undefined,
  pathApi: SkillDiscoveryPathApi
): boolean {
  if (install.scope === 'user') {
    return true
  }
  if (!cwd || !install.projectPath || !pathApi.isAbsolute(install.projectPath)) {
    return false
  }
  const relativePath = pathApi.relative(install.projectPath, cwd)
  return (
    relativePath === '' ||
    (relativePath !== '..' &&
      !relativePath.startsWith(`..${pathApi.sep}`) &&
      !pathApi.isAbsolute(relativePath))
  )
}

function installPriority(install: ClaudePluginInstall): number {
  return install.scope === 'local' ? 2 : install.scope === 'project' ? 1 : 0
}

function installTimestamp(install: ClaudePluginInstall): number {
  const timestamp = Date.parse(install.lastUpdated ?? install.installedAt ?? '')
  return Number.isFinite(timestamp) ? timestamp : 0
}

function selectActiveInstall(
  values: unknown[],
  cwd: string | undefined,
  pathApi: SkillDiscoveryPathApi
): ClaudePluginInstall | null {
  return (
    values
      .map(parseInstall)
      .filter((install): install is ClaudePluginInstall => install !== null)
      .filter(
        (install) =>
          pathApi.isAbsolute(install.installPath) &&
          isProjectInstallApplicable(install, cwd, pathApi)
      )
      .sort(
        (a, b) =>
          installPriority(b) - installPriority(a) ||
          (b.projectPath?.length ?? 0) - (a.projectPath?.length ?? 0) ||
          installTimestamp(b) - installTimestamp(a)
      )[0] ?? null
  )
}

/** Claude finds a linked worktree's plugins at its main repository, but not in folders above it. */
function selectMainRepoInstall(
  values: unknown[],
  mainRepoPath: string,
  pathApi: SkillDiscoveryPathApi
): ClaudePluginInstall | null {
  const mainRepoInstalls = values.filter((value) => {
    const projectPath = parseInstall(value)?.projectPath
    return projectPath !== undefined && pathApi.relative(projectPath, mainRepoPath) === ''
  })
  return selectActiveInstall(mainRepoInstalls, mainRepoPath, pathApi)
}

/** Prefer the higher-priority scope across worktree and main repo; keep worktree on a tie. */
function pickPreferredInstall(
  cwdInstall: ClaudePluginInstall | null,
  mainRepoInstall: ClaudePluginInstall | null
): ClaudePluginInstall | null {
  if (!cwdInstall) {
    return mainRepoInstall
  }
  if (!mainRepoInstall) {
    return cwdInstall
  }
  return installPriority(mainRepoInstall) > installPriority(cwdInstall)
    ? mainRepoInstall
    : cwdInstall
}

type ClaudePluginSkillInstall = { root: SkillScanRoot; installPath: string }

type ClaudePluginResolveArgs = {
  metadata: ClaudePluginMetadata
  cwd?: string
  /** Main repository of a linked git worktree `cwd`, whose project and local installs Claude shares. */
  mainRepoPath?: string
  pathApi?: SkillDiscoveryPathApi
}

export function resolveClaudePluginSkillInstalls(
  args: ClaudePluginResolveArgs
): ClaudePluginSkillInstall[] {
  const pathApi = args.pathApi ?? defaultPathApi
  const installed = parseJsonObject(args.metadata.installedPlugins)?.plugins
  if (!installed || typeof installed !== 'object' || Array.isArray(installed)) {
    return []
  }
  const enabled = readEnabledPlugins(args.metadata.settings)
  const roots = new Map<string, ClaudePluginSkillInstall>()
  for (const [pluginId, rawInstalls] of Object.entries(installed)) {
    if (enabled.get(pluginId) !== true || !Array.isArray(rawInstalls)) {
      continue
    }
    const install = pickPreferredInstall(
      selectActiveInstall(rawInstalls, args.cwd, pathApi),
      args.mainRepoPath ? selectMainRepoInstall(rawInstalls, args.mainRepoPath, pathApi) : null
    )
    if (!install) {
      continue
    }
    const skillsPath = pathApi.join(install.installPath, 'skills')
    // Fallback namespace when the plugin has no manifest name: the `<name>` of `<name>@<marketplace>`.
    const pluginName = pluginId.split('@')[0]
    if (!roots.has(skillsPath)) {
      roots.set(skillsPath, {
        root: {
          id: `claude-plugin-${stablePathId(skillsPath)}`,
          ...skillSourceLabel('skillSourceClaudePlugin', {
            plugin: safePluginLabel(pluginName || pathApi.basename(pluginId))
          }),
          path: skillsPath,
          sourceKind: 'plugin',
          ...(pluginName ? { pluginName } : {}),
          providers: ['claude'],
          owner: 'claude'
        },
        installPath: install.installPath
      })
    }
  }
  return [...roots.values()]
}

type ClaudePluginDiscoveryArgs = { claudeConfigDir: string; cwd?: string; signal?: AbortSignal }

export async function discoverClaudePluginSkillInstalls(
  args: ClaudePluginDiscoveryArgs
): Promise<ClaudePluginSkillInstall[]> {
  const mainRepoPath = await resolveWorktreeMainRepoPath(args.cwd, args.signal)
  const paths = getClaudePluginMetadataPaths(
    args.claudeConfigDir,
    args.cwd,
    defaultPathApi,
    mainRepoPath
  )
  const [installedPlugins, ...settings] = await Promise.all(
    [paths.installedPlugins, ...paths.settings].map((path) =>
      readPluginMetadataFile(path, args.signal)
    )
  )
  return resolveClaudePluginSkillInstalls({
    metadata: { installedPlugins, settings },
    cwd: args.cwd,
    ...(mainRepoPath ? { mainRepoPath } : {})
  })
}

export async function discoverClaudePluginSkillSources(
  args: ClaudePluginDiscoveryArgs
): Promise<SkillScanRoot[]> {
  return (await discoverClaudePluginSkillInstalls(args)).map(({ root }) => root)
}

/** Claude namespaces plugin skills by the manifest `name`, which may differ from the plugin id. */
export function applyClaudePluginManifestContent(
  root: SkillScanRoot,
  manifest: string | null
): SkillScanRoot {
  const manifestName = parseJsonObject(manifest)?.name
  return typeof manifestName === 'string' && manifestName
    ? { ...root, pluginName: manifestName }
    : root
}

export async function applyClaudePluginManifestNames(
  installs: readonly ClaudePluginSkillInstall[],
  signal?: AbortSignal
): Promise<SkillScanRoot[]> {
  return Promise.all(
    installs.map(async ({ root, installPath }) => {
      const manifest = await readPluginMetadataFile(
        join(installPath, '.claude-plugin', 'plugin.json'),
        signal
      )
      return applyClaudePluginManifestContent(root, manifest)
    })
  )
}
