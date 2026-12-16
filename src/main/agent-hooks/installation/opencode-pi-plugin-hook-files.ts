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
import { pathToFileURL } from 'node:url'
import { parseTree, type ParseError } from 'jsonc-parser'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { errorMessage } from '../../../shared/errors/error-message'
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
import { resolveHookEntryPath } from './hook-removal-paths'

/** OpenCode and Pi load Orca's status code as plugin files, outside the hook registry. */
export type PluginHookAgent = 'opencode' | 'pi' | 'omp' | 'prime-agent'

export type PluginHookFiles = { agent: PluginHookAgent; paths: string[]; error: string | null }

type PluginFile = { path: string; target: string }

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

export const PLUGIN_AGENTS: ReadonlySet<string> = new Set([
  'opencode',
  ...PI_HOMES.map(({ agent }) => agent)
])

async function hasMarker(path: string, marker: string): Promise<boolean> {
  try {
    return (await readFile(path, 'utf8')).includes(marker)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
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
  return (await discoverPluginHookFiles(locations)).map(({ agent, paths, error }) => ({
    agent,
    paths,
    error
  }))
}

type Approval = (agent: string, paths: readonly string[]) => void

async function discoverAgentFiles(agent: PluginHookAgent, candidates: string[]) {
  const marker = agent === 'opencode' ? OPENCODE_MARKER : PI_MARKER
  const files: PluginFile[] = []
  const paths = new Set<string>()
  let error: string | null = null
  try {
    const marked = await Promise.all(candidates.map((path) => hasMarker(path, marker)))
    for (const path of candidates.filter((_, index) => marked[index])) {
      const target = await resolveHookEntryPath(path)
      files.push({ path, target })
      paths.add(target)
    }
    for (const { path } of files) {
      if (isTuiPlugin(path)) {
        for (const edit of await tuiConfigEdits(path)) {
          paths.add(edit.target)
        }
      }
    }
  } catch (cause) {
    error = errorMessage(cause)
  }
  return { agent, files, paths: [...paths], error }
}

async function discoverPluginHookFiles(locations: Locations, agents?: readonly string[]) {
  const home = locations.homeDir ?? homedir()
  const selected = (agent: PluginHookAgent) => !agents || agents.includes(agent)
  const pending = PI_HOMES.filter(({ agent }) => selected(agent)).map(({ agent, dir }) =>
    discoverAgentFiles(
      agent,
      PI_EXTENSION_FILES.map((file) => join(home, dir, 'agent', 'extensions', file))
    )
  )
  if (selected('opencode')) {
    const configDir = locations.openCodeConfigDir ?? resolveOpenCodeConfigDirectory()
    pending.unshift(discoverAgentFiles('opencode', openCodeCandidates(configDir)))
  }
  return (await Promise.all(pending)).filter((entry) => entry.error || entry.files.length > 0)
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
    const raw = await readFile(target, 'utf8').catch((error: unknown) => {
      throw new Error(`Could not read ${name}. ${errorMessage(error)}`, { cause: error })
    })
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

async function removeFile(
  agent: PluginHookAgent,
  { path, target }: PluginFile,
  approve?: Approval
): Promise<void> {
  const marker = agent === 'opencode' ? OPENCODE_MARKER : PI_MARKER
  const isTuiEntry = isTuiPlugin(path)
  const before = await lstat(target, { bigint: true })
  // Keep tui.js if the config rewrite fails so the listed plugin still loads.
  if (isTuiEntry) {
    if (!(await hasMarker(target, marker))) {
      return
    }
    for (const edit of await tuiConfigEdits(path)) {
      await replaceTuiConfig(edit, approve)
    }
  }
  const current = await resolveHookEntryPath(path)
  approve?.(agent, [current])
  if (current !== target) {
    throw new Error('Plugin directory changed during removal.')
  }
  if (!(await hasMarker(target, marker))) {
    return
  }
  const after = await lstat(target, { bigint: true })
  if (before.dev !== after.dev || before.ino !== after.ino) {
    throw new Error('Plugin file changed during removal.')
  }
  await unlink(target)
  // Never remove the directory a symlinked TUI plugin folder points to.
  if (isTuiEntry && (await resolveHookEntryPath(dirname(path))) === dirname(target)) {
    const dir = dirname(target)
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
): Promise<PluginHookFiles[]> {
  const found = await discoverPluginHookFiles(options, options.agents)
  return Promise.all(
    found.map(async ({ files, ...entry }) => {
      try {
        options.assertApprovedPaths?.(entry.agent, entry.paths)
        if (entry.error) {
          return entry
        }
        for (const file of files) {
          await removeFile(entry.agent, file, options.assertApprovedPaths)
        }
        return entry
      } catch (error) {
        return { ...entry, error: errorMessage(error) }
      }
    })
  )
}
