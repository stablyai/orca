// OpenCode 1.x and 2.x launch-order MCP config file resolution.
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { publishedPath } from './agent-config-published-path'
import type {
  AgentMcpConfigContext,
  AgentMcpConfigLocation,
  AgentMcpLaunchRead
} from './agent-mcp-config-locations'

const readEnv = (context: AgentMcpConfigContext, name: string): string | undefined =>
  readEnvironmentVariable(context.env, name, context.platform)
const envValue = (context: AgentMcpConfigContext, name: string): string | undefined =>
  readEnv(context, name)?.trim() || undefined
const resolveLaunchPath = (value: string, projectPath?: string): string =>
  projectPath ? resolve(projectPath, value) : value
const configPathKey = (path: string, platform: NodeJS.Platform): string =>
  platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
const xdgConfigHome = (context: AgentMcpConfigContext): string =>
  envValue(context, 'XDG_CONFIG_HOME') ?? join(context.homeDir, '.config')
const openCodeProjectConfigDisabled = (context: AgentMcpConfigContext, release: 1 | 2): boolean => {
  const raw =
    (release === 2 ? readEnv(context, 'OPENCODE_CONFIG_PROJECT_DISABLE') : undefined) ??
    readEnv(context, 'OPENCODE_DISABLE_PROJECT_CONFIG')
  const flag = raw?.trim().toLowerCase()
  return flag === 'true' || flag === '1'
}

async function openCodeProjectDirs(projectPath: string, stopAtGit: boolean): Promise<string[]> {
  const chain: string[] = []
  for (let dir = resolve(projectPath); ; dir = dirname(dir)) {
    chain.push(dir)
    const atGit =
      stopAtGit &&
      (await stat(join(dir, '.git')).then(
        () => true,
        () => false
      ))
    if (atGit || dirname(dir) === dir) {
      break
    }
  }
  return chain.toReversed()
}

const configFiles = (dir: string): string[] => [
  join(dir, 'opencode.json'),
  join(dir, 'opencode.jsonc')
]

const asLocations = (
  scope: AgentMcpConfigLocation['scope'],
  paths: readonly string[]
): AgentMcpConfigLocation[] =>
  paths.map((path) => ({ agent: 'opencode', path, format: 'json', scope }))

// OpenCode 1.18+ deduplicates discovered config directories in first-seen order.
function dedupeExtraDirs(
  entries: readonly { dir: string; scope: AgentMcpConfigLocation['scope'] }[],
  platform: NodeJS.Platform
): AgentMcpConfigLocation[] {
  const seen = new Set<string>()
  return entries.flatMap(({ dir, scope }) => {
    const key = configPathKey(dir, platform)
    if (seen.has(key)) {
      return []
    }
    seen.add(key)
    return asLocations(scope, configFiles(dir))
  })
}

/** System-managed OpenCode config directory, read after `OPENCODE_CONFIG_CONTENT`. */
function openCodeManagedConfigLocations(
  context: AgentMcpConfigContext,
  projectPath?: string
): AgentMcpConfigLocation[] {
  const override = envValue(context, 'OPENCODE_TEST_MANAGED_CONFIG_DIR')
  const dir = override
    ? resolveLaunchPath(override, projectPath)
    : context.platform === 'darwin'
      ? '/Library/Application Support/opencode'
      : context.platform === 'win32'
        ? join(envValue(context, 'ProgramData') ?? 'C:\\ProgramData', 'opencode')
        : '/etc/opencode'
  return asLocations('user', configFiles(dir))
}

function openCodeInlineLocation(context: AgentMcpConfigContext): AgentMcpConfigLocation[] {
  const inlineText = envValue(context, 'OPENCODE_CONFIG_CONTENT')
  return inlineText
    ? [
        {
          agent: 'opencode',
          path: 'OPENCODE_CONFIG_CONTENT',
          format: 'json',
          scope: 'user',
          inlineText
        }
      ]
    : []
}

async function discoveryFileKey(
  file: AgentMcpConfigLocation,
  platform: NodeJS.Platform,
  parents: Map<string, Promise<string>>
): Promise<string> {
  const { path } = file
  const entry = await lstat(path, { bigint: true }).catch((error) =>
    isDefinitiveAbsence(error) ? null : undefined
  )
  // Reuse the reader's link check only for definite absence or a non-link.
  const direct = entry !== undefined && !entry?.isSymbolicLink()
  if (direct) {
    file.directRead = true
  }
  const info = direct ? entry : await stat(path, { bigint: true }).catch(() => null)
  // Some network mounts report inode zero for unrelated files.
  if (info?.ino) {
    return `${info.dev}:${info.ino}`
  }
  try {
    // A symlink still aliases its target while a publish holds the file aside.
    const target = direct ? path : await publishedPath(path)
    const dir = dirname(target)
    const parent = parents.get(dir) ?? realpath(dir)
    parents.set(dir, parent)
    return configPathKey(join(await parent, basename(target)), platform)
  } catch {
    return configPathKey(path, platform)
  }
}

export async function openCodeDiscoveryConfigLocations(
  context: AgentMcpConfigContext,
  projectPath: string | undefined,
  project: AgentMcpConfigLocation[]
): Promise<AgentMcpConfigLocation[]> {
  const custom = envValue(context, 'OPENCODE_CONFIG_DIR')
  const explicit = envValue(context, 'OPENCODE_CONFIG')
  const override = (value: string, kind: 'file' | 'directory'): AgentMcpConfigLocation[] => {
    const path = resolveLaunchPath(value, projectPath)
    const scope = projectPath && !isAbsolute(value) ? 'project' : 'user'
    return asLocations(scope, kind === 'file' ? [path] : configFiles(path))
  }
  const directory = custom
    ? override(custom, 'directory')
    : asLocations('user', configFiles(join(xdgConfigHome(context), 'opencode')))
  const locations = explicit ? [...directory, ...override(explicit, 'file')] : directory
  if (!projectPath) {
    return locations
  }
  // A project file must never also appear as an editable user override.
  const pathKey = (file: AgentMcpConfigLocation) => configPathKey(file.path, context.platform)
  const parents = new Map<string, Promise<string>>()
  const identify = async (file: AgentMcpConfigLocation) =>
    [pathKey(file), await discoveryFileKey(file, context.platform, parents)] as const
  const keys = new Map(await Promise.all([...locations, ...project].map(identify)))
  const key = (file: AgentMcpConfigLocation) => keys.get(pathKey(file))!
  const overrides = new Map<string, AgentMcpConfigLocation>()
  for (const file of locations) {
    const path = key(file)
    const previous = overrides.get(path)
    // The at-rest tray takes the last entry for a server name.
    overrides.delete(path)
    overrides.set(path, previous?.scope === 'project' ? previous : file)
  }
  for (const file of project) {
    overrides.delete(key(file))
  }
  return [...overrides.values(), ...project]
}

/** OpenCode config locations in the merge order `launch.openCodeRelease` loads them. */
export async function openCodeLaunchConfigLocations(
  context: AgentMcpConfigContext,
  launch: AgentMcpLaunchRead,
  projectPath?: string
): Promise<AgentMcpConfigLocation[]> {
  const global = join(xdgConfigHome(context), 'opencode')
  const explicit = envValue(context, 'OPENCODE_CONFIG')
  const custom = envValue(context, 'OPENCODE_CONFIG_DIR')
  const resolvedExplicit = explicit ? resolveLaunchPath(explicit, projectPath) : undefined
  const resolvedCustom = custom ? resolveLaunchPath(custom, projectPath) : undefined
  const projectDirs =
    projectPath && !openCodeProjectConfigDisabled(context, launch.openCodeRelease)
      ? await openCodeProjectDirs(projectPath, launch.openCodeRelease === 1)
      : []
  const explicitLocs = asLocations('user', resolvedExplicit ? [resolvedExplicit] : [])
  const projectDirect = asLocations('project', projectDirs.flatMap(configFiles))

  const tail = [
    ...openCodeInlineLocation(context),
    ...openCodeManagedConfigLocations(context, projectPath)
  ]

  if (launch.openCodeRelease === 2) {
    const userDir = resolvedCustom ?? global
    const projectDot = asLocations(
      'project',
      projectDirs.flatMap((dir) => configFiles(join(dir, '.opencode')))
    )
    return [
      ...asLocations('user', configFiles(userDir)),
      ...explicitLocs,
      ...projectDirect,
      ...projectDot,
      ...tail
    ]
  }

  // OpenCode 1.18+ traverses project `.opencode` leaf-to-root, `~/.opencode`, and `OPENCODE_CONFIG_DIR`.
  // When `OPENCODE_CONFIG_DIR` equals `global`, it reloads first in this pass (before project `.opencode`).
  const keyOf = (dir: string) => configPathKey(dir, context.platform)
  const extraDirs = [
    ...(resolvedCustom && keyOf(resolvedCustom) === keyOf(global)
      ? [{ dir: global, scope: 'user' as const }]
      : []),
    ...projectDirs
      .toReversed()
      .map((dir) => ({ dir: join(dir, '.opencode'), scope: 'project' as const })),
    { dir: join(context.homeDir, '.opencode'), scope: 'user' as const },
    ...(resolvedCustom ? [{ dir: resolvedCustom, scope: 'user' as const }] : [])
  ]
  return [
    ...asLocations('user', [join(global, 'config.json'), ...configFiles(global)]),
    ...explicitLocs,
    ...projectDirect,
    ...dedupeExtraDirs(extraDirs, context.platform),
    ...tail
  ]
}
