import { lstatSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  resolveCanonicalPluginWritePath,
  writeCanonicalOpenCodePluginAtomically,
  writeOverlayOpenCodePluginAtomically
} from '#shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import {
  openCodeServerPluginPaths,
  openCodeTuiPluginDirName,
  readOpenCodeFile,
  resolveOpenCodeTuiSource,
  writeOpenCodeTuiPlugin,
  writeOpenCodeTuiPluginDirectory,
  type ManagedPlugin
} from '#shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { renderOpenCodeTuiConfig } from '#shared/agent-launch/plugins/opencode/opencode-tui-config-registration'
import { OPENCODE_MARKER } from '../../agent-hooks/installation/opencode-pi-plugin-hook-files'
import { isSafeDescendCandidate } from '../../pty/scrollback/overlay-mirror'
import { hasManagedOpenCodeAccounts } from '../accounts/opencode-managed-account-data-dirs'
import { ORCA_OPENCODE_PLUGIN_FILE } from './overlay-dir-names'

// OpenCode 1.3.11 and newer 1.x write exactly this into a config folder right before the npm install there.
// Older text can belong to a version that has no TUI plugins to report instead.
const OPENCODE_1_GITIGNORE = 'node_modules\npackage.json\npackage-lock.json\nbun.lock\n.gitignore'

type InspectedFile = { contents: string | null; isLink: boolean; isForeign: boolean }

function inspectFile(path: string): InspectedFile {
  try {
    const folder = dirname(path)
    // A linked `-tui` folder holds the user's files, not Orca's.
    const isLink = [path, ...(folder.endsWith('-tui') ? [folder] : [])].some(
      (entry) => resolveCanonicalPluginWritePath(entry) !== entry
    )
    const contents = readOpenCodeFile(path)
    return { contents, isLink, isForeign: contents?.includes(OPENCODE_MARKER) === false }
  } catch {
    return { contents: null, isLink: false, isForeign: true }
  }
}

function hasUnfinishedOpenCode1Install(read: (...names: string[]) => string | null): boolean {
  // Managed accounts keep the flat file: only its shell.env hook gives shell commands the host's data folders.
  if (read('.gitignore') !== OPENCODE_1_GITIGNORE || hasManagedOpenCodeAccounts()) {
    return false
  }
  if (read('node_modules', '@opencode-ai', 'plugin', 'package.json') === null) {
    return true
  }
  // npm writes its hidden lockfile last, so a cut-off install has none. OpenCode before npm used bun.lock.
  return ![['node_modules', '.package-lock.json'], ['bun.lock']].some((names) =>
    read(...names)?.includes('@opencode-ai/plugin"')
  )
}

type PluginDestination = {
  configDir: string
  pluginFileName: string
  getSource: () => string
  ownership: 'canonical' | 'overlay'
}

function installedFile(path: string): string | null {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file?.isFile() || file.nlink !== 1 || file.size > 1024 * 1024) {
    return null
  }
  return readOpenCodeFile(path)
}

function installedServer({ configDir, pluginFileName, ownership }: PluginDestination) {
  const plugins = join(configDir, 'plugins')
  const folder = join(plugins, openCodeTuiPluginDirName(pluginFileName))
  const directories = ownership === 'overlay' ? [configDir, plugins, folder] : [plugins, folder]
  for (const path of directories) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat || !isSafeDescendCandidate(stat)) {
      return null
    }
  }
  const paths = openCodeServerPluginPaths(plugins, pluginFileName)
  const found = Object.values(paths).filter((path) => lstatSync(path, { throwIfNoEntry: false }))
  if (found.length !== 1 || (ownership === 'overlay' && found[0] !== paths.flat)) {
    return null
  }
  const server = installedFile(found[0])
  const agent = pluginFileName === ORCA_OPENCODE_PLUGIN_FILE ? 'opencode' : 'opencode2'
  return server?.includes(OPENCODE_MARKER) &&
    server.includes(`const ORCA_STATUS_AGENT = "${agent}";`)
    ? server
    : null
}

// Startup may upgrade a matching pair. Only a launch may install a missing plugin or register a TUI.
export function refreshInstalledOpenCodePlugin(options: PluginDestination): void {
  const server = installedServer(options)
  if (!server) {
    return
  }
  const { configDir, pluginFileName } = options
  const directory = openCodeTuiPluginDirName(pluginFileName)
  const entry = join(configDir, 'plugins', directory, 'tui.js')
  const previous = installedFile(entry)
  if (previous !== resolveOpenCodeTuiSource(server, directory).tuiSource) {
    return
  }
  const source = options.getSource()
  if (options.ownership === 'overlay' && server === source) {
    return
  }
  const { tuiSource, isDerived } = resolveOpenCodeTuiSource(source, directory)
  if (isDerived) {
    const raw =
      readOpenCodeFile(join(configDir, 'tui.jsonc')) ??
      readOpenCodeFile(join(configDir, 'tui.json'))
    if (!raw || renderOpenCodeTuiConfig(raw, configDir, entry, 'canonical') !== raw) {
      return
    }
  }
  if (previous !== tuiSource) {
    if (installedServer(options) !== server || installedFile(entry) !== previous) {
      return
    }
    writeOverlayOpenCodePluginAtomically(entry, tuiSource)
  }
  writeServerPlugin(options, source, true)
}

export function writeOpenCodePluginConfig(
  options: PluginDestination & {
    installsTuiPlugin: boolean
    tuiOnlyDirectory: string | undefined
    managed?: ManagedPlugin
  }
): void {
  const { configDir, ownership, managed } = options
  const pluginsDir = join(configDir, 'plugins')
  const source = options.getSource()
  if (ownership === 'overlay' && (options.installsTuiPlugin || options.tuiOnlyDirectory)) {
    const dir = join(
      pluginsDir,
      options.tuiOnlyDirectory ?? openCodeTuiPluginDirName(options.pluginFileName)
    )
    const folder = lstatSync(dir, { throwIfNoEntry: false })
    if (folder && !isSafeDescendCandidate(folder)) {
      throw new Error('Invalid OpenCode overlay plugin directory')
    }
  }
  if (options.tuiOnlyDirectory) {
    writeOpenCodeTuiPluginDirectory(pluginsDir, options.tuiOnlyDirectory, source, ownership)
    return
  }
  const tuiReports =
    options.installsTuiPlugin &&
    writeOpenCodeTuiPlugin(pluginsDir, options.pluginFileName, source, ownership, managed)
  writeServerPlugin(options, source, tuiReports)
}

function writeServerPlugin(
  { configDir, pluginFileName, ownership }: PluginDestination,
  source: string,
  tuiReports: boolean
): void {
  const paths = openCodeServerPluginPaths(join(configDir, 'plugins'), pluginFileName)
  const inspect = (...names: string[]) => inspectFile(join(...names))
  const flat = inspect(paths.flat)
  if (ownership === 'overlay') {
    // A link in an overlay mirrors a user entry, never Orca's file.
    if (flat.isLink || flat.contents !== source) {
      writeOverlayOpenCodePluginAtomically(paths.flat, source)
    }
    return
  }
  if (flat.isForeign) {
    return
  }
  const nested = inspect(paths.nested)
  // OpenCode 1.x waits for an npm install of its plugin package once `plugins/` holds a server file (#30963).
  // It skips subfolders and OpenCode 2 does not, so the file sits in one after an install that did not finish.
  const nest =
    tuiReports &&
    !flat.isLink &&
    !nested.isLink &&
    !nested.isForeign &&
    hasUnfinishedOpenCode1Install((...names) => inspect(configDir, ...names).contents)
  const [target, previous] = nest ? [nested, flat] : [flat, nested]
  if (target.contents !== source) {
    writeCanonicalOpenCodePluginAtomically(nest ? paths.nested : paths.flat, source)
  }
  // The user can link the flat file to the nested one; equal contents may be that one file.
  const mayBeSameFile = flat.isLink && flat.contents === nested.contents
  if (previous.contents !== null && !previous.isLink && !previous.isForeign && !mayBeSameFile) {
    rmSync(nest ? paths.flat : paths.nested, { force: true })
  }
}
