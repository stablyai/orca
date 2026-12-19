// OpenCode 1.x and 2.x launch-order MCP config file resolution.
import { stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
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
  const keyOf = (dir: string) => (platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir))
  const seen = new Set<string>()
  return entries.flatMap(({ dir, scope }) => {
    const key = keyOf(dir)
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

export function openCodeUserConfigLocations(
  context: AgentMcpConfigContext,
  projectPath?: string
): AgentMcpConfigLocation[] {
  const custom = envValue(context, 'OPENCODE_CONFIG_DIR')
  const explicit = envValue(context, 'OPENCODE_CONFIG')
  const override = (value: string, kind: 'file' | 'directory'): AgentMcpConfigLocation[] => {
    const path = resolveLaunchPath(value, projectPath)
    const files = asLocations('user', kind === 'file' ? [path] : configFiles(path))
    return projectPath && !isAbsolute(value)
      ? files.map((file) => ({ ...file, projectRelative: true }))
      : files
  }
  const directory = custom
    ? override(custom, 'directory')
    : asLocations('user', configFiles(join(xdgConfigHome(context), 'opencode')))
  return explicit ? [...directory, ...override(explicit, 'file')] : directory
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
  const keyOf = (dir: string) =>
    context.platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir)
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
