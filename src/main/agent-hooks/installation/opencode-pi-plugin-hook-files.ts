import { randomUUID } from 'node:crypto'
import { chmod, lstat, readdir, readFile, rm, rmdir, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseTree, type ParseError } from 'jsonc-parser'
import { inspectSourceDirectory } from '../../opencode/status-hooks/overlay-source-ownership'
import {
  getOpenCodePluginSource,
  getOpenCode2PluginSource
} from '../../opencode/status-hooks/plugin-source/status-plugin-module-source'
import {
  openCodeTuiPluginDirName,
  resolveOpenCodeTuiSource
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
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

export type PluginHookFiles = { agent: PluginHookAgent; paths: string[] }

export type PluginHookRemoval = PluginHookFiles & { error: string | null }

// Every generated OpenCode plugin reads Orca's hook endpoint variables.
export const OPENCODE_MARKER = 'ORCA_AGENT_HOOK_'
const PI_MARKER = '@orca-managed-pi-extension'
export const OPENCODE_PLUGIN_FILES = [ORCA_OPENCODE_PLUGIN_FILE, 'orca-opencode2-status.js']
export const PI_EXTENSION_FILES = [
  ORCA_PI_EXTENSION_FILE,
  ORCA_PI_PREFILL_EXTENSION_FILE,
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE
]

export function openCodeFiles(agent: 'opencode' | 'opencode2') {
  const file = agent === 'opencode' ? ORCA_OPENCODE_PLUGIN_FILE : OPENCODE_PLUGIN_FILES[1]
  const source = agent === 'opencode' ? getOpenCodePluginSource() : getOpenCode2PluginSource()
  const dir = openCodeTuiPluginDirName(file)
  return [
    [file, source],
    [join(dir, 'tui.js'), resolveOpenCodeTuiSource(source, dir).tuiSource]
  ] as const
}

export async function readPlugin(path: string) {
  try {
    const file = await lstat(path)
    if (file.isFile() && file.nlink === 1) {
      return await readFile(path, 'utf8')
    }
    return null
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

async function ownedFiles(paths: string[], source?: string): Promise<string[]> {
  const owned = await Promise.all(
    paths.map(async (path) => {
      if ((await inspectSourceDirectory(dirname(path))) !== 'present') {
        return false
      }
      const content = await readPlugin(path).catch(() => null)
      return source ? content === source : content?.startsWith(`// ${PI_MARKER}\n`)
    })
  )
  return paths.filter((_, i) => owned[i])
}

/** Only files carrying Orca's marker; a user's file with the same name is never listed. */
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
    Promise.all(
      (['opencode', 'opencode2'] as const).flatMap((agent) =>
        openCodeFiles(agent).map(([name, source]) =>
          ownedFiles(
            openCodeConfigDirs.map((dir) => join(dir, 'plugins', name)),
            source
          )
        )
      )
    ).then((paths): PluginHookFiles => ({ agent: 'opencode', paths: paths.flat() })),
    ...piAgentDirs.map(async ({ agent, extensionDirs }): Promise<PluginHookFiles> => ({
      agent,
      paths: await ownedFiles(
        extensionDirs.flatMap((dir) => PI_EXTENSION_FILES.map((file) => join(dir, file)))
      )
    }))
  ])
  return entries.filter((entry) => entry.paths.length > 0)
}

// A complete, fsynced sibling is renamed over the config; writing in place truncates it first.
async function replaceTuiConfig(configPath: string, contents: string): Promise<void> {
  const target = configPath
  const mode = process.platform === 'win32' ? undefined : (await lstat(target)).mode & 0o7777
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
    const raw = await readPlugin(configPath)
    if (raw === null) {
      throw new Error('Cannot unregister a plugin through a linked config')
    }
    if (raw === undefined) {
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
  options: PluginHookLocations & { agents?: readonly string[] } = {}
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
