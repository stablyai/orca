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
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseTree, type ParseError } from 'jsonc-parser'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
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

/** OpenCode and Pi load Orca's status code as plugin files, outside the hook registry. */
export type PluginHookAgent = 'opencode' | 'pi' | 'omp' | 'prime-agent'

export type PluginHookFiles = { agent: PluginHookAgent; paths: string[] }

export type PluginHookRemoval = PluginHookFiles & { error: string | null }

type Locations = { homeDir?: string; openCodeConfigDir?: string; env?: NodeJS.ProcessEnv }

// Every generated OpenCode plugin reads Orca's hook endpoint variables.
const OPENCODE_MARKER = 'ORCA_AGENT_HOOK_'
const PI_MARKER = '@orca-managed-pi-extension'
const AGENT_DIR_MAX_LENGTH = 32_768
const OPENCODE_PLUGIN_FILES = [ORCA_OPENCODE_PLUGIN_FILE, 'orca-opencode2-status.js']
const PI_EXTENSION_FILES = [
  ORCA_PI_EXTENSION_FILE,
  ORCA_PI_PREFILL_EXTENSION_FILE,
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE
]
const PI_HOMES: readonly { agent: PluginHookAgent; dir: string; envVar?: string }[] = [
  { agent: 'pi', dir: '.pi', envVar: 'PI_CODING_AGENT_DIR' },
  { agent: 'omp', dir: '.omp' },
  { agent: 'prime-agent', dir: '.prime', envVar: 'PRIME_AGENT_CODING_AGENT_DIR' }
]

function usableAgentDir(value: string | undefined): string | null {
  const candidate = value?.trim()
  if (
    !candidate ||
    candidate.length > AGENT_DIR_MAX_LENGTH ||
    candidate.includes('\0') ||
    !isAbsolute(candidate)
  ) {
    return null
  }
  return resolve(candidate)
}

function pathKey(path: string): string {
  const normalized = resolve(path)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

// Each Pi-compatible agent owns its default agent dir; relocated env dirs are claimed once so
// shared PI_CODING_AGENT_DIR targets are never listed or unlinked twice across agents.
function piAgentDirs(
  home: string,
  env: NodeJS.ProcessEnv
): { agent: PluginHookAgent; dirs: string[] }[] {
  const entries = PI_HOMES.map(({ agent, dir, envVar }) => ({
    agent,
    envVar,
    dirs: [join(home, dir, 'agent')]
  }))
  const claimed = new Set(entries.map((entry) => pathKey(entry.dirs[0])))
  for (const entry of entries) {
    const relocated = entry.envVar ? usableAgentDir(env[entry.envVar]) : null
    if (relocated && !claimed.has(pathKey(relocated))) {
      claimed.add(pathKey(relocated))
      entry.dirs.push(relocated)
    }
  }
  return entries.map(({ agent, dirs }) => ({ agent, dirs }))
}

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

function openCodeCandidates(configDir: string): string[] {
  const pluginsDir = join(configDir, 'plugins')
  return OPENCODE_PLUGIN_FILES.flatMap((file) => [
    join(pluginsDir, file),
    join(pluginsDir, openCodeTuiPluginDirName(file), 'tui.js')
  ])
}

/** Only files carrying Orca's marker; a user's file with the same name is never listed. */
export async function findPluginHookFiles(locations: Locations = {}): Promise<PluginHookFiles[]> {
  const home = locations.homeDir ?? homedir()
  const env = locations.env ?? process.env
  const configDir = locations.openCodeConfigDir ?? resolveOpenCodeConfigDirectory(env, home)
  const entries = await Promise.all([
    withMarker(openCodeCandidates(configDir), OPENCODE_MARKER).then((paths): PluginHookFiles => ({
      agent: 'opencode',
      paths
    })),
    ...piAgentDirs(home, env).map(async ({ agent, dirs }): Promise<PluginHookFiles> => ({
      agent,
      paths: await withMarker(
        dirs.flatMap((dir) => PI_EXTENSION_FILES.map((file) => join(dir, 'extensions', file))),
        PI_MARKER
      )
    }))
  ])
  return entries.filter((entry) => entry.paths.length > 0)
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

// OpenCode 1.x lists the TUI copy in tui.json; a dangling entry would fail its plugin load.
async function unregisterOpenCodeTuiEntry(tuiEntry: string): Promise<void> {
  const configDir = dirname(dirname(dirname(tuiEntry)))
  const href = pathToFileURL(tuiEntry).href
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
    let next = text
    // Back to front: a removal only edits text after the previous item, so earlier offsets stay valid.
    for (let index = items.length - 1; index >= 0; index--) {
      if (items[index].type === 'string' && items[index].value === href) {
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
  options: Locations & { agents?: readonly string[] } = {}
): Promise<PluginHookRemoval[]> {
  const allowed = options.agents ? new Set(options.agents) : null
  const found = (await findPluginHookFiles(options)).filter(
    (entry) => allowed === null || allowed.has(entry.agent)
  )
  return Promise.all(
    found.map(async (entry) => {
      try {
        for (const path of entry.paths) {
          await removeFile(path)
        }
        return { ...entry, error: null }
      } catch (error) {
        return { ...entry, error: error instanceof Error ? error.message : String(error) }
      }
    })
  )
}
