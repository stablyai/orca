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

async function hasMarker(path: string, marker: string): Promise<boolean> {
  try {
    return (await readFile(path, 'utf8')).includes(marker)
  } catch {
    return false
  }
}

async function withMarker(paths: string[], marker: string): Promise<string[]> {
  const marked = await Promise.all(paths.map((path) => hasMarker(path, marker)))
  return paths.filter((_, index) => marked[index])
}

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
  const entries = await scanPluginHookFiles(locations)
  return entries.filter((entry) => entry.paths.length).map(({ agent, paths }) => ({ agent, paths }))
}

async function scanPluginHookFiles(
  locations: PluginHookLocations
): Promise<(PluginHookFiles & { tuiEntries?: string[] })[]> {
  const home = locations.homeDir ?? homedir()
  const env = locations.env ?? process.env
  const { openCodeConfigDirs, piAgentDirs } = await resolvePluginHookDirectories(
    home,
    env,
    locations
  )
  return Promise.all([
    ...(['opencode', 'opencode2'] as const).map(async (agent) => {
      const candidates = openCodeConfigDirs.flatMap((dir) =>
        openCodeCandidates(dir, openCodePlugins[agent])
      )
      const paths = await withMarker(candidates, OPENCODE_MARKER)
      const tuiEntries = candidates.filter(
        (path) => basename(path) === 'tui.js' && !paths.includes(path)
      )
      return { agent, paths, tuiEntries }
    }),
    ...piAgentDirs.map(async ({ agent, extensionDirs }): Promise<PluginHookFiles> => ({
      agent,
      paths: await withMarker(
        extensionDirs.flatMap((dir) => PI_EXTENSION_FILES.map((file) => join(dir, file))),
        PI_MARKER
      )
    }))
  ])
}

async function readTextOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

// A complete, fsynced sibling is renamed over the config; writing in place truncates it first.
async function replaceTuiConfig(configPath: string, contents: string): Promise<void> {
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
    if (errors.length || list?.type !== 'array') {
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
      await replaceTuiConfig(configPath, bom + next)
    }
  }
}

async function removeFile(path: string): Promise<void> {
  const isTuiEntry = path.endsWith(`${join('-tui', 'tui.js')}`)
  // Config first: if its rewrite fails, tui.js stays so the listed plugin loads and a retry finds it.
  if (isTuiEntry) {
    await unregisterOpenCodeTuiEntry(path)
  }
  await unlink(path)
  const dir = dirname(path)
  if (dir.endsWith('-tui') && (await readdir(dir)).length === 0) {
    await rmdir(dir)
  }
}

export async function removePluginHookFiles(
  options: PluginHookLocations & { agents?: readonly string[] } = {}
): Promise<PluginHookRemoval[]> {
  const allowed = options.agents ? new Set(options.agents) : null
  const results: PluginHookRemoval[] = []
  // Both OpenCode versions edit the same tui.json.
  for (const { tuiEntries, ...entry } of await scanPluginHookFiles(options)) {
    if (allowed && !allowed.has(entry.agent)) {
      continue
    }
    try {
      for (const path of tuiEntries ?? []) {
        // Only a missing file leaves a stale registration. Keep unmarked files and symlinks.
        await lstat(path).catch(async (error) => {
          if (error.code === 'ENOENT') {
            await unregisterOpenCodeTuiEntry(path)
          }
        })
      }
      for (const path of entry.paths) {
        await removeFile(path)
      }
      if (entry.paths.length) {
        results.push({ ...entry, error: null })
      }
    } catch (error) {
      results.push({
        ...entry,
        error: errorMessage(error),
        errorCode: error instanceof Error && 'code' in error ? String(error.code) : undefined
      })
    }
  }
  return results
}
