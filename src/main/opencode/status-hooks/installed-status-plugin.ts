import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderOpenCodeTuiConfig } from '#shared/agent-launch/plugins/opencode/opencode-tui-config-registration'
import {
  openCodeServerPluginPaths,
  openCodeTuiPluginDirName,
  resolveOpenCodeTuiSource,
  type ManagedPlugin
} from '#shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { isFileMissing } from '#shared/errors/errno-code'
import { nodeFileContentsEqual } from '#shared/file-content/node-file-content-equality'
import { OPENCODE_MARKER } from '../../agent-hooks/installation/opencode-pi-plugin-hook-files'
import { isSafeDescendCandidate } from '../../pty/scrollback/overlay-mirror'
import { ORCA_OPENCODE_PLUGIN_FILE } from './overlay-dir-names'

async function existingPath(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (!isFileMissing(error)) {
      throw error
    }
    return undefined
  }
}

async function hasTuiRegistration(configDir: string, entry: string): Promise<boolean> {
  const jsonc = join(configDir, 'tui.jsonc')
  const file = (await existingPath(jsonc)) ? jsonc : join(configDir, 'tui.json')
  const raw = await readFile(file, 'utf8')
  return renderOpenCodeTuiConfig(raw, configDir, entry, 'canonical') === raw
}

// Startup may upgrade a matching pair. Only a launch may restore missing files or registration.
export async function readInstalledStatusPlugin(
  configDir: string,
  pluginFileName: string,
  overlay: boolean
): Promise<ManagedPlugin['installed']> {
  const plugins = join(configDir, 'plugins')
  const directory = openCodeTuiPluginDirName(pluginFileName)
  const folder = join(plugins, directory)
  for (const path of overlay ? [configDir, plugins, folder] : [plugins, folder]) {
    if (!isSafeDescendCandidate(await lstat(path))) {
      return undefined
    }
  }
  const paths = openCodeServerPluginPaths(plugins, pluginFileName)
  const [flat, nested] = await Promise.all([existingPath(paths.flat), existingPath(paths.nested)])
  if (nested && (flat || overlay)) {
    return undefined
  }
  const entry = join(folder, 'tui.js')
  for (const file of [flat ?? nested, await lstat(entry)]) {
    if (!file?.isFile() || file.nlink !== 1 || file.size > 1024 * 1024) {
      return undefined
    }
  }
  const serverPath = nested ? paths.nested : paths.flat
  const server = await readFile(serverPath, 'utf8')
  const agent = pluginFileName === ORCA_OPENCODE_PLUGIN_FILE ? 'opencode' : 'opencode2'
  if (
    !server.includes(OPENCODE_MARKER) ||
    !server.includes(`const ORCA_STATUS_AGENT = "${agent}";`)
  ) {
    return undefined
  }
  const { tuiSource, isDerived } = resolveOpenCodeTuiSource(server, directory)
  if (
    !(await nodeFileContentsEqual(entry, tuiSource)) ||
    (agent === 'opencode' && (!isDerived || !(await hasTuiRegistration(configDir, entry))))
  ) {
    return undefined
  }
  return { serverPath, server, tui: tuiSource }
}
