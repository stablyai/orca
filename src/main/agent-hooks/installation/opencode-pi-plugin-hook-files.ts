import { chmod, readdir, readFile, rm, rmdir, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseTree, type ParseError } from 'jsonc-parser'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { splitByteOrderMark } from '../../../shared/text/byte-order-mark'
import {
  durableWriteTempPath,
  renameDurable,
  writeTempFileDurable
} from '../../filesystem/durable-file-write'
import { publishedPath } from '../../mcp-servers/agent-configs/agent-config-published-path'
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

type Locations = { homeDir?: string; openCodeConfigDir?: string }

// Every generated OpenCode plugin reads Orca's hook endpoint variables.
const OPENCODE_MARKER = 'ORCA_AGENT_HOOK_'
const PI_MARKER = '@orca-managed-pi-extension'
const OPENCODE_PLUGIN_FILES = [ORCA_OPENCODE_PLUGIN_FILE, 'orca-opencode2-status.js']
const PI_EXTENSION_FILES = [
  ORCA_PI_EXTENSION_FILE,
  ORCA_PI_PREFILL_EXTENSION_FILE,
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE
]
const PI_HOMES: readonly { agent: PluginHookAgent; dir: string }[] = [
  { agent: 'pi', dir: '.pi' },
  { agent: 'omp', dir: '.omp' },
  { agent: 'prime-agent', dir: '.prime' }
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
  const configDir = locations.openCodeConfigDir ?? resolveOpenCodeConfigDirectory()
  const entries = await Promise.all([
    withMarker(openCodeCandidates(configDir), OPENCODE_MARKER).then((paths): PluginHookFiles => ({
      agent: 'opencode',
      paths
    })),
    ...PI_HOMES.map(async ({ agent, dir }): Promise<PluginHookFiles> => ({
      agent,
      paths: await withMarker(
        PI_EXTENSION_FILES.map((file) => join(home, dir, 'agent', 'extensions', file)),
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

// Temp file + rename: a failed write must not truncate the user's tui.json. Symlinks are written through.
async function replaceTextFileAtomically(path: string, text: string): Promise<void> {
  const target = await publishedPath(path)
  const mode = (await stat(target)).mode & 0o777
  const temporary = durableWriteTempPath(target)
  try {
    await writeTempFileDurable(temporary, text, mode)
    await chmod(temporary, mode)
    await renameDurable(temporary, target)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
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
      await replaceTextFileAtomically(configPath, bom + next)
    }
  }
}

async function removeFile(path: string): Promise<void> {
  const isTuiEntry = path.endsWith(`${join('-tui', 'tui.js')}`)
  // Unregister first: if the tui.json rewrite fails, tui.js stays so a retry finds it again.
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
