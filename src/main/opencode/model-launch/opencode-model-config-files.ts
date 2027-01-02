import { join, resolve } from 'node:path'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { ancestry } from '../../native-chat/agent-model-catalog/agent-project-model-override'

type ModelConfigFilesInput = {
  env: Readonly<Record<string, string>>
  homePath: string
  directory: string
}

/** Where OpenCode 1.x, or a fork under its own `app` name and `<APP>_*` variables, keeps user config. */
export type OpenCodeConfigLayout = {
  app: string
  names: readonly string[]
  homeFolders: readonly string[]
  /** A fork's own override of the XDG config directory, when its env sets one. */
  globalDirectory?: (env: Readonly<Record<string, string>>) => string | undefined
}

const OPENCODE_LAYOUT: OpenCodeConfigLayout = {
  app: 'opencode',
  names: ['opencode.json', 'opencode.jsonc'],
  homeFolders: ['.opencode']
}

/** The user-level config files the layout's agent merges, in any folder. */
export function openCodeUserConfigFiles(
  { env, homePath, directory }: ModelConfigFilesInput,
  { app, names, homeFolders, globalDirectory: forkGlobalDirectory }: OpenCodeConfigLayout
): string[] {
  const prefix = app.toUpperCase()
  const configDirectory = readEnvironmentVariable(env, `${prefix}_CONFIG_DIR`)?.trim()
  const explicit = readEnvironmentVariable(env, `${prefix}_CONFIG`)?.trim()
  const globalDirectory =
    forkGlobalDirectory?.(env) ?? resolveOpenCodeConfigDirectory(env, homePath, app)
  const files = [
    // 1.x also reads config.json here, and keeps reading it when <APP>_CONFIG_DIR is set.
    ...['config.json', ...names].map((name) => join(globalDirectory, name)),
    ...(configDirectory
      ? names.map((name) => join(resolve(directory, configDirectory), name))
      : []),
    ...(explicit ? [resolve(directory, explicit)] : []),
    // 1.x reads these even for a folder outside home.
    ...homeFolders.flatMap((folder) => names.map((name) => join(homePath, folder, name)))
  ]
  return [...new Set(files)]
}

/** Config files OpenCode 1.x or 2.x merges in `directory`, ordered lowest to highest precedence. */
export function openCodeModelConfigFiles(input: ModelConfigFilesInput): string[] {
  const { env, homePath, directory } = input
  const configDirectory = readEnvironmentVariable(env, 'OPENCODE_CONFIG_DIR')?.trim()
  const explicit = readEnvironmentVariable(env, 'OPENCODE_CONFIG')?.trim()
  const globalDirectory = resolveOpenCodeConfigDirectory(env, homePath, OPENCODE_LAYOUT.app)
  // Root-to-leaf matches upstream merge precedence: direct project files first, then `.opencode` dirs.
  const ancestors = ancestry(directory).toReversed()
  const names = OPENCODE_LAYOUT.names
  const files = [
    ...['config.json', ...names].map((name) => join(globalDirectory, name)),
    ...(explicit ? [resolve(directory, explicit)] : []),
    ...OPENCODE_LAYOUT.homeFolders.flatMap((folder) =>
      names.map((name) => join(homePath, folder, name))
    ),
    ...ancestors.flatMap((dir) => names.map((name) => join(dir, name))),
    ...ancestors.flatMap((dir) =>
      OPENCODE_LAYOUT.homeFolders.flatMap((folder) => names.map((name) => join(dir, folder, name)))
    ),
    ...(configDirectory ? names.map((name) => join(resolve(directory, configDirectory), name)) : [])
  ]
  return [...new Set(files.toReversed())].toReversed()
}

const OPENCODE_PLUGIN_DIR_NAMES = ['plugin', 'plugins'] as const

/** Plugin directories OpenCode scans in `directory`, ordered lowest to highest precedence. */
export function openCodePluginDirectories(input: ModelConfigFilesInput): string[] {
  const { env, homePath, directory } = input
  const configDirectory = readEnvironmentVariable(env, 'OPENCODE_CONFIG_DIR')?.trim()
  const globalDirectory = resolveOpenCodeConfigDirectory(env, homePath, OPENCODE_LAYOUT.app)
  const ancestors = ancestry(directory).toReversed()
  const roots = [
    globalDirectory,
    ...OPENCODE_LAYOUT.homeFolders.map((folder) => join(homePath, folder)),
    ...ancestors.flatMap((dir) => OPENCODE_LAYOUT.homeFolders.map((folder) => join(dir, folder))),
    ...(configDirectory ? [resolve(directory, configDirectory)] : [])
  ]
  const directories = roots.flatMap((root) =>
    OPENCODE_PLUGIN_DIR_NAMES.map((name) => join(root, name))
  )
  return [...new Set(directories)]
}
