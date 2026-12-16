import { randomUUID } from 'node:crypto'
import { chmod, readdir, readFile, realpath, rm, rmdir, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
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
  return (await discoverPluginHookFiles(locations)).map(({ agent, paths }) => ({ agent, paths }))
}

type Approval = (agent: string, paths: readonly string[]) => void

async function discoverPluginHookFiles(locations: Locations) {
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
  return Promise.all(
    entries
      .filter((entry) => entry.paths.length > 0)
      .map(async ({ agent, paths: files }) => {
        const paths = new Set(files)
        if (agent === 'opencode') {
          for (const file of files.filter(isTuiPlugin)) {
            for (const edit of await tuiConfigEdits(file)) {
              paths.add(edit.target)
            }
          }
        }
        return { agent, files, paths: [...paths] }
      })
  )
}

type TuiEdit = { configPath: string; target: string; raw: string; contents: string }

function isTuiPlugin(path: string): boolean {
  return path.endsWith(join('-tui', 'tui.js'))
}

// A complete, fsynced sibling is renamed over the config; writing in place truncates it first.
async function replaceTuiConfig(edit: TuiEdit, approve?: Approval): Promise<void> {
  const { configPath, target, raw, contents } = edit
  approve?.('opencode', [target])
  // Like the hooks.json writer: no creation mode on Windows, where it only sets read-only.
  const mode = process.platform === 'win32' ? undefined : (await stat(target)).mode & 0o7777
  const tmpPath = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeTempFileDurable(tmpPath, contents, mode)
    if (mode !== undefined) {
      // The umask narrows a creation mode.
      await chmod(tmpPath, mode)
    }
    const current = await realpath(configPath)
    approve?.('opencode', [current])
    if (current !== target || (await readFile(target, 'utf8')) !== raw) {
      throw new Error('OpenCode configuration changed during removal.')
    }
    await renameDurable(tmpPath, target)
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

// OpenCode 1.x lists the TUI copy in tui.json; a dangling entry would fail its plugin load.
async function tuiConfigEdits(tuiEntry: string): Promise<TuiEdit[]> {
  const edits: TuiEdit[] = []
  const configDir = dirname(dirname(dirname(tuiEntry)))
  const href = pathToFileURL(tuiEntry).href
  for (const name of ['tui.jsonc', 'tui.json']) {
    const configPath = join(configDir, name)
    let target: string
    try {
      target = await realpath(configPath)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      throw error
    }
    const raw = await readFile(target, 'utf8')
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
    if (next !== text && !edits.some((edit) => edit.target === target)) {
      edits.push({ configPath, target, raw, contents: bom + next })
    }
  }
  return edits
}

async function removeFile(path: string, approve?: Approval): Promise<void> {
  const isTuiEntry = isTuiPlugin(path)
  // Config first: if its rewrite fails, tui.js stays so the listed plugin loads and a retry finds it.
  if (isTuiEntry) {
    for (const edit of await tuiConfigEdits(path)) {
      await replaceTuiConfig(edit, approve)
    }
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
  options: Locations & {
    agents?: readonly string[]
    assertApprovedPaths?: Approval
  } = {}
): Promise<PluginHookRemoval[]> {
  const allowed = options.agents ? new Set(options.agents) : null
  const found = (await discoverPluginHookFiles(options)).filter(
    (entry) => allowed === null || allowed.has(entry.agent)
  )
  return Promise.all(
    found.map(async ({ files, ...entry }) => {
      try {
        options.assertApprovedPaths?.(entry.agent, entry.paths)
        for (const path of files) {
          if (await hasMarker(path, entry.agent === 'opencode' ? OPENCODE_MARKER : PI_MARKER)) {
            await removeFile(path, options.assertApprovedPaths)
          }
        }
        return { ...entry, error: null }
      } catch (error) {
        return { ...entry, error: error instanceof Error ? error.message : String(error) }
      }
    })
  )
}
