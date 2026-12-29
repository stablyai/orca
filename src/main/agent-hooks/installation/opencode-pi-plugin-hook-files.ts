import { errnoCodeOrUnknown, isFileMissing } from '#shared/errors/errno-code'
import { randomUUID } from 'node:crypto'
import {
  chmod,
  lstat,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  unlink
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseTree, type ParseError } from 'jsonc-parser'
import {
  openCodeServerPluginPaths,
  openCodeTuiPluginDirName
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { splitByteOrderMark } from '../../../shared/text/byte-order-mark'
import { errorMessage } from '../../../shared/errors/error-message'
import { renameDurable, writeTempFileDurable } from '../../filesystem/durable-file-write'
import {
  findActiveJsonNode,
  removeJsonNode
} from '../../mcp-servers/agent-configs/json-property-removal'
import { ORCA_OPENCODE_PLUGIN_FILE } from '../../opencode/status-hooks/overlay-dir-names'
import { ORCA_PI_AGENT_STATUS_EXTENSION_FILE } from '../../pi/managed-extensions/agent-status/agent-status-extension-source'
import { ORCA_PI_PREFILL_EXTENSION_FILE } from '../../pi/managed-extensions/prefill-extension-source'
import { ORCA_PI_EXTENSION_FILE } from '../../pi/managed-extensions/titlebar-extension-source'
import {
  resolvePluginHookDirectories,
  type PluginHookAgent,
  type PluginHookLocations
} from './plugin-hook-directories'

/** OpenCode and Pi load Orca's status code as plugin files, outside the hook registry. */
export type { PluginHookAgent }

export type PluginHookFiles = { agent: PluginHookAgent; paths: string[] }

export type PluginHookRemoval = PluginHookFiles & { error: string | null; errorCode?: string }

// Every generated OpenCode plugin reads Orca's hook endpoint variables.
export const OPENCODE_MARKER = 'ORCA_AGENT_HOOK_'
const PI_MARKER = '@orca-managed-pi-extension'
const openCodePlugins = {
  opencode: ORCA_OPENCODE_PLUGIN_FILE,
  opencode2: 'orca-opencode2-status.js'
}
export const OPENCODE_PLUGIN_FILES = Object.values(openCodePlugins)
export const PI_EXTENSION_FILES = [
  ORCA_PI_EXTENSION_FILE,
  ORCA_PI_PREFILL_EXTENSION_FILE,
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE
]

function openCodeCandidates(configDir: string, file: string): string[] {
  const pluginsDir = join(configDir, 'plugins')
  return [
    ...Object.values(openCodeServerPluginPaths(pluginsDir, file)),
    join(pluginsDir, openCodeTuiPluginDirName(file), 'tui.js')
  ]
}

/** Only files carrying Orca's marker; a user's file with the same name is never listed. */
export async function findPluginHookFiles(
  locations: PluginHookLocations = {}
): Promise<PluginHookFiles[]> {
  return (await scanPlugins(locations, false)).map(({ agent, paths }) => ({ agent, paths }))
}

async function scanPlugins(locations: PluginHookLocations, remove: boolean) {
  const home = locations.homeDir ?? homedir()
  const env = locations.env ?? process.env
  const { openCodeConfigDirs, piAgentDirs } = await resolvePluginHookDirectories(
    home,
    env,
    locations
  )
  const results: PluginHookRemoval[] = []
  async function scan(agent: PluginHookAgent, paths: string[], marker: string) {
    if (locations.agents && !locations.agents.includes(agent)) {
      return
    }
    const entry: PluginHookRemoval = { agent, paths: [], error: null }
    try {
      for (const path of paths) {
        const text = await readTextOrNull(path)
        if (text?.includes(marker)) {
          if (!remove || (await removeFile(path, marker))) {
            entry.paths.push(path)
          }
        } else if (remove && text === null && basename(path) === 'tui.js') {
          const link = await lstat(path).catch(missingOnly)
          if (!link) {
            await unregisterOpenCodeTuiEntry(path)
          }
        }
      }
    } catch (error) {
      if (!remove) {
        throw error
      }
      entry.error = errorMessage(error)
      entry.errorCode = errnoCodeOrUnknown(error)
    }
    if (entry.paths.length || entry.error) {
      results.push(entry)
    }
  }
  for (const agent of ['opencode', 'opencode2'] as const) {
    const file = openCodePlugins[agent]
    const paths = openCodeConfigDirs.flatMap((dir) => openCodeCandidates(dir, file))
    await scan(agent, paths, OPENCODE_MARKER)
  }
  for (const { agent, extensionDirs } of piAgentDirs) {
    const paths = extensionDirs.flatMap((dir) => PI_EXTENSION_FILES.map((file) => join(dir, file)))
    await scan(agent, paths, PI_MARKER)
  }
  return results
}

function missingOnly(error: unknown) {
  if (!isFileMissing(error)) {
    throw error
  }
  return null
}
const readTextOrNull = (path: string) => readFile(path, 'utf8').catch(missingOnly)

// A complete, fsynced sibling is renamed over the config; writing in place truncates it first.
async function replaceTuiConfig(configPath: string, original: string, contents: string) {
  // A dotfile symlink stays: its file is replaced, as on install.
  const target = (await lstat(configPath)).isSymbolicLink()
    ? await realpath(configPath)
    : configPath
  // Like the hooks.json writer: no creation mode on Windows, where it only sets read-only.
  const mode = process.platform === 'win32' ? undefined : (await stat(target)).mode & 0o7777
  const tmpPath = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeTempFileDurable(tmpPath, contents, mode)
    if (mode !== undefined) {
      // The umask narrows a creation mode.
      await chmod(tmpPath, mode)
    }
    if ((await readTextOrNull(configPath)) !== original) {
      throw new Error('OpenCode config changed during cleanup')
    }
    await renameDurable(tmpPath, target)
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

async function matchesTuiEntry(
  value: unknown,
  href: string,
  targetReal: string | null
): Promise<boolean> {
  if (typeof value !== 'string') {
    return false
  }
  if (value === href) {
    return true
  }
  if (targetReal === null || !value.startsWith('file://')) {
    return false
  }
  try {
    const candidate = await realpath(fileURLToPath(value))
    return process.platform === 'win32'
      ? candidate.toLowerCase() === targetReal
      : candidate === targetReal
  } catch {
    return false
  }
}

// OpenCode 1.x lists the TUI copy in tui.json; a dangling entry would fail its plugin load.
async function unregisterOpenCodeTuiEntry(tuiEntry: string): Promise<void> {
  const configDir = dirname(dirname(dirname(tuiEntry)))
  const href = pathToFileURL(tuiEntry).href
  const targetRealRaw = await realpath(tuiEntry).catch(() => null)
  const targetReal =
    targetRealRaw && process.platform === 'win32' ? targetRealRaw.toLowerCase() : targetRealRaw
  for (const name of ['tui.jsonc', 'tui.json']) {
    const configPath = join(configDir, name)
    const raw = await readTextOrNull(configPath)
    if (raw === null) {
      continue
    }
    const { bom, text } = splitByteOrderMark(raw)
    const errors: ParseError[] = []
    const tree = parseTree(text, errors, { allowTrailingComma: true })
    const list = findActiveJsonNode(tree, ['plugin'])
    if (errors.length) {
      throw new Error('Invalid OpenCode TUI config')
    }
    if (list?.type !== 'array') {
      continue
    }
    const items = list.children ?? []
    const matches = await Promise.all(
      items.map((item) =>
        item.type === 'string'
          ? matchesTuiEntry(item.value, href, targetReal)
          : Promise.resolve(false)
      )
    )
    let next = text
    // Back to front: a removal only edits text after the previous item, so earlier offsets stay valid.
    for (let index = items.length - 1; index >= 0; index--) {
      if (matches[index]) {
        next = removeJsonNode(next, items[index], items[index - 1])
      }
    }
    if (next !== text) {
      await replaceTuiConfig(configPath, raw, bom + next)
    }
  }
}

async function removeFile(path: string, marker: string) {
  const isTuiEntry = path.endsWith(`${join('-tui', 'tui.js')}`)
  // Config first: if its rewrite fails, tui.js stays so the listed plugin loads and a retry finds it.
  if (isTuiEntry) {
    await unregisterOpenCodeTuiEntry(path)
    if (!(await readTextOrNull(path))?.includes(marker)) {
      return false
    }
  }
  await unlink(path).catch(missingOnly)
  const dir = dirname(path)
  if (dir.endsWith('-tui') && (await readdir(dir).catch(missingOnly))?.length === 0) {
    await rmdir(dir).catch(missingOnly)
  }
  return true
}

export async function removePluginHookFiles(
  options: PluginHookLocations = {}
): Promise<PluginHookRemoval[]> {
  return scanPlugins(options, true)
}
