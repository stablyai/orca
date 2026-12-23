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
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { splitByteOrderMark } from '../../../shared/text/byte-order-mark'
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

export type PluginHookFiles = {
  agent: PluginHookAgent
  paths: string[]
  /** First per-candidate discovery error; that candidate stays listed and unremoved. Absent when clean. */
  error?: string | null
}

export type PluginHookRemoval = Omit<PluginHookFiles, 'error'> & { error: string | null }

// Every generated OpenCode plugin reads Orca's hook endpoint variables.
export const OPENCODE_MARKER = 'ORCA_AGENT_HOOK_'
const PI_MARKER = '@orca-managed-pi-extension'
export const OPENCODE_PLUGIN_FILES = [ORCA_OPENCODE_PLUGIN_FILE, 'orca-opencode2-status.js']
export const PI_EXTENSION_FILES = [
  ORCA_PI_EXTENSION_FILE,
  ORCA_PI_PREFILL_EXTENSION_FILE,
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE
]

// Only a genuinely absent candidate is not a plugin; an unreadable one must not read as removed.
function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

async function hasMarker(path: string, marker: string): Promise<boolean> {
  let contents: string
  try {
    contents = await readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) {
      return false
    }
    throw error
  }
  return contents.includes(marker)
}

const AGENT_MARKERS: Record<PluginHookAgent, string> = {
  opencode: OPENCODE_MARKER,
  pi: PI_MARKER,
  omp: PI_MARKER,
  'prime-agent': PI_MARKER
}

// One bad candidate (unreadable, a directory) is listed with the error, never aborting the rest.
async function discoverMarked(
  paths: string[],
  marker: string
): Promise<{ paths: string[]; error: string | null }> {
  const probed = await Promise.all(
    paths.map(async (path) => {
      try {
        const error: string | null = null
        return { path, marked: await hasMarker(path, marker), error }
      } catch (error) {
        return {
          path,
          marked: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    })
  )
  return {
    paths: probed
      .filter((probe) => probe.marked || probe.error !== null)
      .map((probe) => probe.path),
    error: probed.find((probe) => probe.error !== null)?.error ?? null
  }
}

function openCodeCandidates(configDir: string): string[] {
  const pluginsDir = join(configDir, 'plugins')
  return OPENCODE_PLUGIN_FILES.flatMap((file) => [
    join(pluginsDir, file),
    join(pluginsDir, openCodeTuiPluginDirName(file), 'tui.js')
  ])
}

/** Files carrying Orca's marker; a user's same-name file is not listed, unreadable candidates carry an error. */
export async function findPluginHookFiles(
  locations: PluginHookLocations = {}
): Promise<PluginHookFiles[]> {
  const home = locations.homeDir ?? homedir()
  const env = locations.env ?? process.env
  const { openCodeConfigDirs, piAgentDirs } = await resolvePluginHookDirectories(
    home,
    env,
    locations
  )
  const entries = await Promise.all([
    discoverMarked(openCodeConfigDirs.flatMap(openCodeCandidates), OPENCODE_MARKER).then(
      ({ paths, error }): PluginHookFiles => ({
        agent: 'opencode',
        paths,
        ...(error ? { error } : {})
      })
    ),
    ...piAgentDirs.map(async ({ agent, extensionDirs }): Promise<PluginHookFiles> => {
      const { paths, error } = await discoverMarked(
        extensionDirs.flatMap((dir) => PI_EXTENSION_FILES.map((file) => join(dir, file))),
        PI_MARKER
      )
      return { agent, paths, ...(error ? { error } : {}) }
    })
  ])
  return entries.filter((entry) => entry.paths.length > 0)
}

async function readTextOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) {
      return null
    }
    throw error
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
    // A malformed config cannot prove the entry is gone, so the plugin must stay for a retry.
    if (errors.length > 0) {
      throw new Error(
        `Could not parse ${configPath}: ${errors.map((e) => `offset ${e.offset} length ${e.length}`).join(', ')}`
      )
    }
    const list = findActiveJsonNode(tree, ['plugin'])
    if (list === undefined) {
      continue
    }
    if (list.type !== 'array') {
      throw new Error(`Expected a plugin list in ${configPath}`)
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
  if (isTuiEntry) {
    const dir = dirname(path)
    if ((await readdir(dir)).length === 0) {
      await rmdir(dir)
    }
  }
}

export async function removePluginHookFiles(
  options: PluginHookLocations & { agents?: readonly string[] } = {}
): Promise<PluginHookRemoval[]> {
  const allowed = options.agents ? new Set(options.agents) : null
  const found = (await findPluginHookFiles(options)).filter(
    (entry) => allowed === null || allowed.has(entry.agent)
  )
  return Promise.all(
    found.map(async (entry) => {
      let error: string | null = entry.error ?? null
      for (const path of entry.paths) {
        try {
          // Re-probe: a candidate that could not be read at discovery is never unlinked blind.
          if (!(await hasMarker(path, AGENT_MARKERS[entry.agent]))) {
            continue
          }
          await removeFile(path)
        } catch (caught) {
          error ??= caught instanceof Error ? caught.message : String(caught)
        }
      }
      return { ...entry, error }
    })
  )
}
