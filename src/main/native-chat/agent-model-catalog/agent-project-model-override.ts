import type { Dirent } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { independentAgentModelCatalog } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  checkDroidSettings,
  readDroidSettings,
  statDroidPath
} from './agent-model-catalog-droid-settings'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import {
  copilotSettingsMayPickModel,
  cursorCliConfigMayPickModel,
  droidSettingsMayPickModel,
  ompSettingsMayPickModel,
  openCodeAgentFileMayPickModel,
  openCodeConfigMayPickModel,
  piSettingsMayPickModel
} from './agent-project-model-config-keys'
import { resolveHiddenProbeCwdAsync, withHiddenProbeCwdRecovery } from '../../lib/hidden-probe-cwd'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

// Project model/effort settings invalidate the account default without resolving a replacement.

async function isProjectRoot(dir: string, signal?: AbortSignal): Promise<boolean> {
  const git = join(dir, '.git')
  const inspect = (path: string) => (signal ? statDroidPath(path, signal) : stat(path))
  try {
    if ((await inspect(git)).isFile()) {
      return true
    }
    await inspect(join(git, 'HEAD'))
    return true
  } catch {
    return false
  }
}

async function projectConfigDirectories(cwd: string, signal?: AbortSignal): Promise<string[]> {
  const chain: string[] = []
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    signal?.throwIfAborted()
    chain.push(dir)
    if (await isProjectRoot(dir, signal)) {
      return chain
    }
    if (dirname(dir) === dir) {
      return [resolve(cwd)]
    }
  }
}

type ProjectModelFile = {
  path: string
  mayPickModel: (text: string) => boolean
}

type ProjectModelLayers = {
  files: readonly ProjectModelFile[]
  agentFolders?: readonly { path: string; recursive: boolean }[]
  codeFolders?: readonly string[]
  /** Include ancestors above the project root. */
  wholeAncestry?: boolean
}

const files = (
  paths: readonly string[],
  mayPickModel: (text: string) => boolean
): ProjectModelFile[] => paths.map((path) => ({ path, mayPickModel }))

// OpenCode 2.x reads every ancestor, including above the nearest .git root.
const OPENCODE_PROJECT_MODEL_LAYERS: ProjectModelLayers = {
  wholeAncestry: true,
  files: files(
    ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'],
    openCodeConfigMayPickModel
  ),
  agentFolders: [
    { path: '.opencode/agent', recursive: true },
    { path: '.opencode/agents', recursive: true },
    { path: '.opencode/mode', recursive: false },
    { path: '.opencode/modes', recursive: false }
  ]
}

const PROJECT_MODEL_LAYERS: Readonly<Record<string, ProjectModelLayers>> = {
  droid: {
    files: files(
      ['.factory/settings.json', '.factory/settings.local.json'],
      droidSettingsMayPickModel
    )
  },
  opencode: OPENCODE_PROJECT_MODEL_LAYERS,
  opencode2: OPENCODE_PROJECT_MODEL_LAYERS,
  // OMP also merges other agents' project settings.
  omp: {
    files: [
      ...files(
        [
          '.omp/settings.json',
          '.claude/settings.json',
          '.cursor/settings.json',
          '.gemini/settings.json',
          'opencode.json'
        ],
        (text) => ompSettingsMayPickModel(text, 'json')
      ),
      ...files(['.omp/config.yml', '.omp/config.yaml'], (text) =>
        ompSettingsMayPickModel(text, 'yaml')
      ),
      ...files(['.codex/config.toml'], (text) => ompSettingsMayPickModel(text, 'toml'))
    ]
  },
  pi: {
    files: files(['.pi/settings.json'], piSettingsMayPickModel),
    codeFolders: ['.pi/extensions']
  },
  // Cursor merges .cursor/cli.json from the project root down to the folder it runs in.
  cursor: { files: files(['.cursor/cli.json'], cursorCliConfigMayPickModel) },
  // Copilot layers repo settings over the user's own.
  copilot: {
    files: files(
      ['.github/copilot/settings.json', '.github/copilot/settings.local.json'],
      copilotSettingsMayPickModel
    )
  }
}

// Parsing blocks the main process, so larger files are never parsed.
const MAX_PROJECT_FILE_BYTES = 256 * 1024

/** Unreadable or oversized files may override defaults; absent files cannot. */
async function fileMayPickModel(
  path: string,
  mayPickModel: (text: string) => boolean
): Promise<boolean> {
  let text: string
  try {
    const { handle, stats } = await openLocalRegularFile(path)
    try {
      const bytes = await readLocalFileBounded(handle, MAX_PROJECT_FILE_BYTES, stats.size)
      text = bytes.toString('utf8')
    } finally {
      await handle.close()
    }
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
  return mayPickModel(text)
}

// Bound reads; catalogs over the cap remain conservatively capable of overriding defaults.
const MAX_AGENT_FILES = 200

async function agentFolderMayPickModel(folder: string, recursive: boolean): Promise<boolean> {
  let entries: Dirent[]
  try {
    entries = await readdir(folder, { withFileTypes: true, recursive })
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
  const markdown = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  if (markdown.length > MAX_AGENT_FILES) {
    return true
  }
  const found = await Promise.all(
    markdown.map((entry) =>
      fileMayPickModel(join(entry.parentPath, entry.name), openCodeAgentFileMayPickModel)
    )
  )
  return found.some(Boolean)
}

/** Non-dotfile extension content can change models arbitrarily. */
async function codeFolderMayPickModel(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder)).some((name) => !name.startsWith('.'))
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

/** Exclude account-home config already covered by CLI resolution. */
async function directoryMayOverride(
  dir: string,
  layers: ProjectModelLayers,
  accountHomePath: string | null
): Promise<boolean> {
  const home = accountHomePath === null ? null : resolve(accountHomePath)
  const found = await Promise.all([
    ...layers.files
      .filter((file) => dirname(join(dir, file.path)) !== home)
      .map((file) => fileMayPickModel(join(dir, file.path), file.mayPickModel)),
    ...(layers.agentFolders ?? []).map((folder) =>
      agentFolderMayPickModel(join(dir, folder.path), folder.recursive)
    ),
    ...(layers.codeFolders ?? [])
      .filter((folder) => dirname(join(dir, folder)) !== home)
      .map((folder) => codeFolderMayPickModel(join(dir, folder)))
  ])
  return found.some(Boolean)
}

export function ancestry(cwd: string): string[] {
  const chain: string[] = []
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    chain.push(dir)
    if (dirname(dir) === dir) {
      return chain
    }
  }
}

// These agents pick models from the account's configuration in every workspace.
export function agentReadsProjectModelConfig(agent: string): boolean {
  return (
    agent !== 'grok' &&
    agent !== 'antigravity' &&
    agent !== 'hermes' &&
    agent !== 'minimax-code' &&
    agent !== 'zcode'
  )
}

export function canVerifyAccountDefault(agent: string): boolean {
  return !agentReadsProjectModelConfig(agent) || PROJECT_MODEL_LAYERS[agent] !== undefined
}

function dshMayLoadEnv(dir: string): Promise<boolean> {
  return stat(join(resolve(dir), '.env')).then(
    () => true,
    (error: unknown) => !isDefinitiveAbsence(error)
  )
}

// Empty workspaces can share one probe, but launching it in home could pick up an unrelated .env.
export async function dshCatalogFolder(workspacePath?: string): Promise<string> {
  const source = workspacePath || homedir()
  if (await dshMayLoadEnv(source)) {
    return source
  }
  const shared = await resolveHiddenProbeCwdAsync().catch(() => null)
  if (!shared) {
    return source
  }
  return withHiddenProbeCwdRecovery(shared, async (dir = shared) =>
    (await stat(dir)).isDirectory() && !(await dshMayLoadEnv(dir)) ? dir : source
  ).catch(() => source)
}

async function isDroidHomeAlias(dir: string, home: string, signal: AbortSignal): Promise<boolean> {
  const entry = await statDroidPath(dir, signal)
  const account = await statDroidPath(home, signal)
  return entry.ino !== 0n && entry.dev === account.dev && entry.ino === account.ino
}

export async function workspaceMayOverrideDefaultModel(input: {
  agent: string
  workspacePath: string
  accountHomePath: string | null
}): Promise<boolean> {
  // Claude and Codex pickers follow the account wherever the chat runs.
  if (!agentReadsProjectModelConfig(input.agent) || independentAgentModelCatalog(input.agent)) {
    return false
  }
  if (input.agent === 'dsh') {
    return dshMayLoadEnv(input.workspacePath)
  }
  // Unknown project layers may override defaults anywhere.
  const layers = PROJECT_MODEL_LAYERS[input.agent]
  if (!layers) {
    return true
  }
  if (input.agent === 'droid') {
    return checkDroidSettings(async (signal) => {
      const home = input.accountHomePath ? resolve(input.accountHomePath) : null
      for (const dir of await projectConfigDirectories(input.workspacePath, signal)) {
        for (const file of layers.files) {
          const accountFile = file.path === '.factory/settings.json'
          if (accountFile && dir === home) {
            continue
          }
          let text: string
          try {
            text = await readDroidSettings(join(dir, file.path), signal)
          } catch (error) {
            if (isDefinitiveAbsence(error)) {
              continue
            }
            return true
          }
          if (!file.mayPickModel(text)) {
            continue
          }
          if (accountFile && home && (await isDroidHomeAlias(dir, home, signal))) {
            continue
          }
          return true
        }
      }
      return false
    }, true)
  }
  const dirs = layers.wholeAncestry
    ? ancestry(input.workspacePath)
    : await projectConfigDirectories(input.workspacePath)
  const results = await Promise.all(
    dirs.map((dir) => directoryMayOverride(dir, layers, input.accountHomePath))
  )
  return results.some(Boolean)
}
