import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../shared/file-access/cross-platform-path'
import { readAgentConfigText } from '../agent-configs/agent-config-file-write'
import { codexSourceHome } from '../agent-configs/agent-mcp-config-locations'
import {
  parseAgentMcpConfigText,
  readAgentProjectMcpServerNames,
  valueAtKeyPath
} from '../agent-configs/agent-mcp-config-read'

/** Add trusted parent layers within the checkout Orca is launching in. */
export async function codexTerminalAncestorMcpNames(
  cwd: string | undefined,
  checkout: string | undefined,
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  if (
    !cwd ||
    !checkout ||
    !isAbsolute(cwd) ||
    !isAbsolute(checkout) ||
    !relativePathInsideRoot(checkout, cwd)
  ) {
    return []
  }
  const home = codexSourceHome({ env, homeDir: homedir(), platform: process.platform })
  const [realCwd, realCheckout, text] = await Promise.all([
    realpath(cwd).catch(() => null),
    realpath(checkout).catch(() => null),
    readAgentConfigText(join(home, 'config.toml'), { recoverHeld: false }).catch(() => null)
  ])
  const config = text && parseAgentMcpConfigText(text, 'toml')
  if (!realCwd || !realCheckout || !relativePathInsideRoot(realCheckout, realCwd) || !config) {
    return []
  }
  const markers = config.project_root_markers
  if (
    markers !== undefined &&
    !(Array.isArray(markers) && markers.length === 1 && markers[0] === '.git')
  ) {
    return []
  }
  const projects = config.projects
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) {
    return []
  }
  const trust = new Map(
    Object.entries(projects).map(([path, project]) => [
      normalizeRuntimePathForComparison(path),
      valueAtKeyPath(project, ['trust_level'])
    ])
  )
  if (![...trust.values()].includes('trusted')) {
    return []
  }

  const ancestors: string[] = []
  for (let dir = realCwd; ; dir = dirname(dir)) {
    const git = join(dir, '.git')
    const marker = await stat(git).catch(() => null)
    if (dir !== realCwd) {
      ancestors.push(dir)
    }
    if (
      marker?.isFile() ||
      (marker?.isDirectory() && (await stat(join(git, 'HEAD')).catch(() => null)))
    ) {
      const rootTrust = trust.get(normalizeRuntimePathForComparison(dir))
      const ownDirectories = ancestors.filter(
        (parent) =>
          (trust.get(normalizeRuntimePathForComparison(parent)) ?? rootTrust) === 'trusted'
      )
      const names = await Promise.all(
        ownDirectories.map((parent) => readAgentProjectMcpServerNames('codex', parent))
      )
      return [...new Set(names.flatMap((layer) => [...layer]))]
    }
    if (dir === realCheckout || dir === dirname(dir)) {
      return []
    }
  }
}
