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

function openCodeProjectConfigDisabled(context: AgentMcpConfigContext): boolean {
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

// Forward dedupe preserves first-seen directory order (so OPENCODE_CONFIG_DIR === global stays before project files).
function dedupeFirst(
  locations: readonly AgentMcpConfigLocation[],
  platform: NodeJS.Platform
): AgentMcpConfigLocation[] {
  const seen = new Set<string>()
  return locations.filter((location) => {
    const key = platform === 'win32' ? location.path.toLowerCase() : location.path
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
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
  const project = asLocations('project', [
    ...projectDirs.flatMap(configFiles),
    ...projectDirs.flatMap((dir) => configFiles(join(dir, '.opencode')))
  ])
  const explicitLocs = asLocations('user', resolvedExplicit ? [resolvedExplicit] : [])
  const raw =
    launch.openCodeRelease === 2
      ? [...asLocations('user', configFiles(resolvedCustom ?? global)), ...explicitLocs, ...project]
      : [
          ...asLocations('user', [join(global, 'config.json'), ...configFiles(global)]),
          ...explicitLocs,
          ...project,
          ...asLocations(
            'user',
            [
              join(context.homeDir, '.opencode'),
              ...(resolvedCustom ? [resolvedCustom] : [])
            ].flatMap(configFiles)
          )
        ]
  return dedupeFirst(raw, context.platform)
}
