import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  resolveCanonicalPluginWritePath,
  writeCanonicalOpenCodePluginAtomically,
  writeOverlayOpenCodePluginAtomically
} from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import {
  openCodeServerPluginPaths,
  readOpenCodeFile,
  writeOpenCodeTuiPlugin,
  writeOpenCodeTuiPluginDirectory,
  type ManagedPlugin
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { OPENCODE_MARKER } from '../../agent-hooks/installation/opencode-pi-plugin-hook-files'
import { hasManagedOpenCodeAccounts } from '../accounts/opencode-managed-account-data-dirs'

// OpenCode 1.x writes exactly this into a config folder right before it starts the npm install there.
const OPENCODE_1_GITIGNORE =
  /^node_modules\npackage\.json\n(package-lock\.json\n)?bun\.lock\n\.gitignore$/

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

export function writeOpenCodePluginConfig(options: {
  configDir: string
  pluginFileName: string
  getSource: () => string
  installsTuiPlugin: boolean
  tuiOnlyDirectory: string | undefined
  ownership: 'canonical' | 'overlay'
  managed?: ManagedPlugin
}): void {
  const { configDir, ownership, managed } = options
  const pluginsDir = join(configDir, 'plugins')
  const source = options.getSource()
  if (options.tuiOnlyDirectory) {
    writeOpenCodeTuiPluginDirectory(pluginsDir, options.tuiOnlyDirectory, source, ownership)
    return
  }
  const tuiReports =
    options.installsTuiPlugin &&
    writeOpenCodeTuiPlugin(pluginsDir, options.pluginFileName, source, ownership, managed)
  const paths = openCodeServerPluginPaths(pluginsDir, options.pluginFileName)
  // npm writes its hidden lockfile last, so a cut-off install has none. OpenCode before npm used bun.lock.
  const installFiles = [
    '.gitignore',
    join('node_modules', '@opencode-ai', 'plugin', 'package.json'),
    join('node_modules', '.package-lock.json'),
    'bun.lock'
  ].map((name) => join(configDir, name))
  const [flat, nested, started, installed, ...locks] = [
    paths.flat,
    paths.nested,
    ...(ownership === 'overlay' ? [] : installFiles)
  ].map(inspectFile)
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
  // OpenCode 1.x waits for an npm install of its plugin package once `plugins/` holds a server file (#30963).
  // It skips subfolders and OpenCode 2 does not, so the file sits in one after an install that did not finish.
  // Managed accounts keep the flat file: only its shell.env hook gives shell commands the host's data folders.
  const nest =
    tuiReports &&
    !flat.isLink &&
    !nested.isLink &&
    !nested.isForeign &&
    OPENCODE_1_GITIGNORE.test(started.contents ?? '') &&
    (installed.contents === null ||
      !locks.some(({ contents }) => contents?.includes('@opencode-ai/plugin"'))) &&
    !hasManagedOpenCodeAccounts()
  const [target, previous] = nest ? [nested, flat] : [flat, nested]
  if (target.contents !== source) {
    writeCanonicalOpenCodePluginAtomically(nest ? paths.nested : paths.flat, source)
  }
  if (previous.contents !== null && !previous.isLink && !previous.isForeign) {
    rmSync(nest ? paths.flat : paths.nested, { force: true })
  }
}
