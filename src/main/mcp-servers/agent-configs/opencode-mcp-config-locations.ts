// OpenCode 1.x and 2.x launch-order MCP config file resolution.
import { stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import type {
  AgentMcpConfigContext,
  AgentMcpConfigLocation,
  AgentMcpLaunchRead
} from './agent-mcp-config-locations'

const envValue = (context: AgentMcpConfigContext, name: string): string | undefined =>
  readEnvironmentVariable(context.env, name, context.platform)?.trim() || undefined
const resolveLaunchPath = (value: string, projectPath?: string): string =>
  projectPath ? resolve(projectPath, value) : value
const xdgConfigHome = (context: AgentMcpConfigContext): string =>
  envValue(context, 'XDG_CONFIG_HOME') ?? join(context.homeDir, '.config')
const openCodeProjectConfigDisabled = (context: AgentMcpConfigContext): boolean => {
  const flag = envValue(context, 'OPENCODE_DISABLE_PROJECT_CONFIG')?.toLowerCase()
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

// OpenCode 1.18+ deduplicates discovered config directories in first-seen order (excluding global).
function dedupeExtraDirs(
  initial: string,
  entries: readonly { dir: string; scope: AgentMcpConfigLocation['scope'] }[],
  platform: NodeJS.Platform
): AgentMcpConfigLocation[] {
  const keyOf = (dir: string) => (platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir))
  const seen = new Set<string>([keyOf(initial)])
  return entries.flatMap(({ dir, scope }) => {
    const key = keyOf(dir)
    if (seen.has(key)) {
      return []
    }
    seen.add(key)
    return asLocations(scope, configFiles(dir))
  })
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
    projectPath && !openCodeProjectConfigDisabled(context)
      ? await openCodeProjectDirs(projectPath, launch.openCodeRelease === 1)
      : []
  const explicitLocs = asLocations('user', resolvedExplicit ? [resolvedExplicit] : [])
  const projectDirect = asLocations('project', projectDirs.flatMap(configFiles))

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
      ...projectDot
    ]
  }

  // OpenCode 1.18+ traverses project `.opencode` dirs leaf-to-root, then `~/.opencode` and `OPENCODE_CONFIG_DIR`,
  // deduplicating only the directory list while keeping global, explicit, and project-file loads independent.
  const extraDirs = [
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
    ...dedupeExtraDirs(global, extraDirs, context.platform)
  ]
}
