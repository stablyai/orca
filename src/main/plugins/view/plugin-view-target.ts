import { PluginCliError, PluginNotFoundError } from '#shared/plugins/approval/plugin-cli-approval'
import { matchPluginFile } from '#shared/plugins/contributions/plugin-file-match'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import { pluginFrameContentRevision } from '../development/plugin-dev-revision'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'

/** What `plugins.open` / `plugins.shot` need of the plugin service; a fake in tests. */
export type PluginViewSource =
  | { approved: ValidDiscoveredPlugin; revision: string }
  | {
      list(): Promise<PluginHostListEntry[]>
      findValidPlugin(pluginKey: string): ValidDiscoveredPlugin | null
    }

export type PluginViewPanelTarget = {
  pluginKey: string
  panelId: string
  title: string
  ui: 'components' | 'html'
  placement: 'sidebar' | 'page'
  /** The `rev` its guest URL carries now; the drawn panel must come from it. */
  guestRevision: string
}

export type PluginViewEditorTarget = { pluginKey: string; editorId: string; title: string }

function refuse(message: string, nextSteps: string[]): PluginCliError {
  return new PluginCliError('invalid_argument', message, { nextSteps })
}

const LIVE_STATUSES = new Set(['running', 'idle', 'restarting'])

async function liveEntry(
  source: PluginViewSource,
  pluginKey: string
): Promise<ValidDiscoveredPlugin> {
  if ('approved' in source) {
    if (source.approved.pluginKey !== pluginKey) {
      throw new PluginNotFoundError(pluginKey)
    }
    return source.approved
  }
  const entry = (await source.list()).find((candidate) => candidate.pluginKey === pluginKey)
  const plugin = source.findValidPlugin(pluginKey)
  if (!entry || !plugin) {
    throw new PluginNotFoundError(pluginKey)
  }
  if (!LIVE_STATUSES.has(entry.status)) {
    const why =
      entry.status === 'pending'
        ? 'is waiting for approval'
        : `is ${entry.status}${entry.error ? `: ${entry.error}` : ''}`
    throw refuse(`${pluginKey} ${why}, so Orca shows none of its panels or editors.`, [
      entry.status === 'pending'
        ? `Approve it first: \`orca plugin enable ${pluginKey}\` prints what it would get.`
        : `\`orca plugin logs ${pluginKey}\` shows why; fix it, then run this again.`
    ])
  }
  return plugin
}

export async function resolvePluginViewPanel(
  source: PluginViewSource,
  pluginKey: string,
  panelId: string | undefined
): Promise<PluginViewPanelTarget> {
  const plugin = await liveEntry(source, pluginKey)
  const panels = plugin.manifest.contributes.panels
  const panel = panelId === undefined ? panels[0] : panels.find((entry) => entry.id === panelId)
  if (!panel) {
    throw refuse(
      panels.length === 0
        ? `${pluginKey} contributes no panels.`
        : `${pluginKey} has no panel ${panelId}.`,
      panels.length === 0
        ? ['Add one under contributes.panels in orca-plugin.json.']
        : [`Its panels: ${panels.map((entry) => entry.id).join(', ')}.`]
    )
  }
  return {
    pluginKey,
    panelId: panel.id,
    title: panel.title,
    ui: panel.ui === 'components' ? 'components' : 'html',
    placement: panel.placement === 'page' ? 'page' : 'sidebar',
    guestRevision: 'revision' in source ? source.revision : pluginFrameContentRevision(plugin)
  }
}

/** The plugin's first custom editor whose file match takes `filePath`. */
export async function resolvePluginViewEditor(
  source: PluginViewSource,
  pluginKey: string,
  filePath: string
): Promise<PluginViewEditorTarget> {
  const plugin = await liveEntry(source, pluginKey)
  const editors = plugin.manifest.contributes.customEditors
  const editor = editors.find((entry) => matchPluginFile(filePath, entry) !== null)
  if (!editor) {
    throw refuse(
      editors.length === 0
        ? `${pluginKey} contributes no custom editors.`
        : `No ${pluginKey} editor opens ${filePath}.`,
      editors.length === 0
        ? ['Add one under contributes.customEditors in orca-plugin.json.']
        : editors.map(
            (entry) =>
              `${entry.id} opens ${[...entry.filenames, ...entry.extensions.map((ext) => `*${ext}`)].join(', ')}.`
          )
    )
  }
  return { pluginKey, editorId: editor.id, title: editor.title }
}

/** `shot --status-bar` / `--window`: the plugin must be live, so its chrome is drawn. */
export async function resolvePluginViewLive(
  source: PluginViewSource,
  pluginKey: string
): Promise<{ pluginKey: string; title: string }> {
  const plugin = await liveEntry(source, pluginKey)
  return { pluginKey, title: plugin.manifest.name }
}
