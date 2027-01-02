import type { PluginCatalogType } from '#shared/plugins/catalog/plugin-catalog-release'
import { PLUGIN_LANGUAGE_PACK_MIN_COVERAGE } from '#shared/plugins/languages/plugin-language-pack-usability'
import {
  PLUGIN_PAGE_SUMMARY_DETAIL,
  type PluginContributionSummaryItem
} from '#shared/plugins/contributions/plugin-contribution-summary'
import {
  PLUGIN_CONTRIBUTION_POINT_POLICY,
  type PluginContributionPoint
} from '#shared/plugins/contributions/plugin-contribution-points'
import type { PluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import { pluginMcpServerListing } from '#shared/plugins/contributions/plugin-mcp-server-contribution'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { languageDisplayName } from '@/i18n/ui-intl-formatters'
import { customEditorTakeover } from './plugin-custom-editor-takeover'
import { fileList } from './plugin-contribution-file-list'
import {
  chatAppContributionRows,
  fontContributionRows,
  mcpServerContributionRows,
  statusBarContributionRows,
  vmRecipeContributionRows,
  statusBarItemTitles,
  withMode
} from './plugin-contribution-row-labels'

/** The manifest points shown as named rows; commands, shortcuts, events and settings have their
 *  own lists, and hooks show as the trusted-worker access they need. */
export type PluginContributionKind = Exclude<
  PluginContributionPoint,
  'commands' | 'keybindings' | 'events' | 'hooks' | 'settings'
>

/** One named thing a plugin adds, ready to show as a row. */
export type PluginContribution = {
  key: string
  kind: PluginContributionKind
  title: string
  detail: string
  tone: 'default' | 'warning' | 'destructive'
}

/** What a plugin adds, minus commands, from either its manifest or Orca's live registrations. */
export type PluginContributionSource = {
  themes: readonly { id: string; label: string; base?: 'light' | 'dark' }[]
  terminalThemes: readonly { id: string; label: string; mode?: 'light' | 'dark' | 'unknown' }[]
  iconThemes: readonly { id: string; label: string }[]
  /** Family names as the manifest writes them. */
  fonts: readonly string[]
  syntaxes: readonly {
    id: string
    label: string
    extensions: readonly string[]
    filenames: readonly string[]
    failed?: boolean
  }[]
  /** Coverage is known only once a pack is installed. */
  languagePacks: readonly { locale: string; coverage?: number }[]
  panels: readonly { title: string; placement?: 'sidebar' | 'page' }[]
  customEditors: readonly {
    title: string
    extensions: readonly string[]
    filenames: readonly string[]
    /** Absent when only a catalog summary names the editor. */
    priority?: 'default' | 'option'
  }[]
  vmRecipes: readonly string[]
  newFiles: readonly { title: string; extension: string }[]
  statusBarItems: readonly string[]
  usageProviders: readonly string[]
  /** Each server's name with its URL or the command line that starts it. */
  mcpServers: readonly { name: string; detail: string }[]
  chatApps: readonly string[]
}

export const EMPTY_CONTRIBUTION_SOURCE: PluginContributionSource = {
  themes: [],
  terminalThemes: [],
  iconThemes: [],
  fonts: [],
  syntaxes: [],
  languagePacks: [],
  panels: [],
  customEditors: [],
  vmRecipes: [],
  newFiles: [],
  statusBarItems: [],
  usageProviders: [],
  mcpServers: [],
  chatApps: []
}

/** "recipes/ubuntu-dev.json" → "Ubuntu dev"; manifests name these files by path only. */
export function nameFromContributionPath(path: string): string {
  const file = path.split('/').pop() ?? path
  const words = file
    .replace(/\.json$/i, '')
    .replace(/[-_.]+/g, ' ')
    .trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : path
}

export function manifestContributionSource(manifest: PluginManifest): PluginContributionSource {
  const { contributes } = manifest
  // Why label: the source shares the shape of Orca's live registrations, which name it so.
  const titled = <Item extends { title: string }>({ title, ...item }: Item) => ({
    ...item,
    label: title
  })
  return {
    themes: contributes.themes.map(titled),
    terminalThemes: contributes.terminalThemes.map(titled),
    iconThemes: contributes.iconThemes.map(titled),
    fonts: contributes.fonts.map((font) => font.family),
    syntaxes: contributes.syntaxes.map(titled),
    languagePacks: contributes.languagePacks,
    panels: contributes.panels,
    // An omitted priority opens files by default.
    customEditors: contributes.customEditors.map((editor) => ({
      ...editor,
      priority: editor.priority ?? 'default'
    })),
    vmRecipes: contributes.vmRecipes.map((recipe) => nameFromContributionPath(recipe.path)),
    newFiles: contributes.newFiles,
    statusBarItems: statusBarItemTitles(contributes.statusBarItems),
    usageProviders: contributes.usageProviders?.map(({ title }) => title) ?? [],
    mcpServers: contributes.mcpServers.map(pluginMcpServerListing),
    chatApps: contributes.chatApps?.map((chatApp) => chatApp.name) ?? []
  }
}

/** What a catalog summary names, in the same shape; theme modes come from its preview palettes. */
export function summaryContributionSource(
  summary: readonly PluginContributionSummaryItem[],
  themePreview: readonly { label: string; base: 'light' | 'dark' }[] = []
): PluginContributionSource {
  const of = (kind: PluginContributionSummaryItem['kind']) =>
    summary.filter((item) => item.kind === kind)
  const base = (label: string) => themePreview.find((theme) => theme.label === label)?.base
  return {
    themes: of('themes').map((item) => ({
      id: item.name,
      label: item.name,
      base: base(item.name)
    })),
    terminalThemes: of('terminalThemes').map((item) => ({
      id: item.name,
      label: item.name,
      mode: base(item.name)
    })),
    iconThemes: of('iconThemes').map((item) => ({ id: item.name, label: item.name })),
    fonts: of('fonts').map((item) => item.name),
    syntaxes: of('syntaxes').map((item) => ({
      id: item.name,
      label: item.name,
      extensions: item.detail ? item.detail.split(', ') : [],
      filenames: []
    })),
    languagePacks: of('languagePacks').map((item) => ({ locale: item.name })),
    panels: of('panels').map((item) => ({
      title: item.name,
      placement: item.detail === PLUGIN_PAGE_SUMMARY_DETAIL ? 'page' : 'sidebar'
    })),
    customEditors: of('customEditors').map((item) => ({
      title: item.name,
      extensions: item.detail ? item.detail.split(', ') : [],
      filenames: []
    })),
    vmRecipes: of('vmRecipes').map((item) => nameFromContributionPath(item.name)),
    newFiles: of('newFiles').map((item) => ({ title: item.name, extension: item.detail ?? '' })),
    statusBarItems: of('statusBarItems').map((item) => item.name),
    usageProviders: of('usageProviders').map(({ name }) => name),
    // Why no detail: install checks a summary's names, not its details, so a catalog's address or
    // command line could differ from what runs.
    mcpServers: of('mcpServers').map((item) => ({ name: item.name, detail: '' })),
    chatApps: of('chatApps').map((item) => item.name)
  }
}

function languageDetail(
  coverage: number | undefined,
  t: Translate = translate
): Pick<PluginContribution, 'detail' | 'tone'> {
  const label = t(
    'auto.components.settings.PluginDetailSections.typeLanguagePack',
    'Interface language'
  )
  if (coverage === undefined) {
    return { detail: label, tone: 'default' }
  }
  if (coverage < PLUGIN_LANGUAGE_PACK_MIN_COVERAGE) {
    return {
      detail: t(
        'auto.components.settings.pluginContributions.languageIncomplete',
        '{{value0}}% translated, too incomplete to use as Orca’s language',
        { value0: coverage }
      ),
      tone: 'warning'
    }
  }
  return {
    detail: t(
      'auto.components.settings.pluginContributions.languageCoverage',
      'Interface language · {{value0}}% translated',
      { value0: coverage }
    ),
    tone: 'default'
  }
}

/** Every named contribution as a row, in the order a reader scans: looks, languages, then UI. */
export function describePluginContributions(
  source: PluginContributionSource,
  t: Translate = translate,
  intlLocale?: string
): PluginContribution[] {
  const rows: PluginContribution[] = []
  for (const theme of source.themes) {
    rows.push({
      key: `themes:${theme.id}`,
      kind: 'themes',
      title: theme.label,
      detail: withMode(
        t('auto.components.settings.PluginDetailSections.typeAppTheme', 'App theme'),
        theme.base,
        t
      ),
      tone: 'default'
    })
  }
  for (const theme of source.terminalThemes) {
    rows.push({
      key: `terminalThemes:${theme.id}`,
      kind: 'terminalThemes',
      title: theme.label,
      detail: withMode(
        t('auto.components.settings.PluginDetailSections.typeTerminalTheme', 'Terminal theme'),
        theme.mode,
        t
      ),
      tone: 'default'
    })
  }
  for (const theme of source.iconThemes) {
    rows.push({
      key: `iconThemes:${theme.id}`,
      kind: 'iconThemes',
      title: theme.label,
      detail: t('auto.components.settings.PluginDetailSections.typeIconTheme', 'File icon theme'),
      tone: 'default'
    })
  }
  rows.push(...fontContributionRows(source.fonts, t))
  for (const syntax of source.syntaxes) {
    const files = fileList(syntax.extensions, syntax.filenames)
    const label = t(
      'auto.components.settings.PluginDetailSections.typeSyntax',
      'Syntax highlighting'
    )
    rows.push({
      key: `syntaxes:${syntax.id}`,
      kind: 'syntaxes',
      title: syntax.label,
      detail: syntax.failed
        ? t(
            'auto.components.settings.PluginSettingsRow.syntaxFailed',
            'Highlighting stopped: this grammar failed.'
          )
        : files
          ? `${label} · ${files}`
          : label,
      tone: syntax.failed ? 'destructive' : 'default'
    })
  }
  for (const language of source.languagePacks) {
    rows.push({
      key: `languagePacks:${language.locale}`,
      kind: 'languagePacks',
      title: languageDisplayName(language.locale, intlLocale),
      ...languageDetail(language.coverage, t)
    })
  }
  for (const [index, { title, placement }] of source.panels.entries()) {
    rows.push({
      key: `panels:${index}`,
      kind: 'panels',
      title,
      detail:
        placement === 'page'
          ? t('auto.components.settings.PluginDetailSections.page', 'Full page')
          : t('auto.components.settings.PluginDetailSections.panel', 'Sidebar panel'),
      tone: 'default'
    })
  }
  for (const [index, editor] of source.customEditors.entries()) {
    const label = t('auto.components.settings.PluginDetailSections.customEditor', 'Editor')
    const files = fileList(editor.extensions, editor.filenames)
    const takeover = customEditorTakeover(editor, t)
    rows.push({
      key: `customEditors:${index}`,
      kind: 'customEditors',
      title: editor.title,
      detail: [label, files, takeover].filter(Boolean).join(' · '),
      tone: takeover ? 'warning' : 'default'
    })
  }
  for (const [index, newFile] of source.newFiles.entries()) {
    // Why no name: the row title is the menu item itself, so title and detail read as one line.
    const label = t(
      'auto.components.settings.pluginContributions.newFileMenu',
      'Adds to the + menu'
    )
    rows.push({
      key: `newFiles:${index}`,
      kind: 'newFiles',
      title: newFile.title,
      detail: newFile.extension ? `${label} · ${newFile.extension}` : label,
      tone: 'default'
    })
  }
  rows.push(...statusBarContributionRows(source.statusBarItems, t))
  for (const [index, title] of source.usageProviders.entries()) {
    rows.push({
      key: `usageProviders:${index}`,
      kind: 'usageProviders',
      title,
      detail: t('statusBar.usage.pluginProviders', 'Plugin usage'),
      tone: 'default'
    })
  }
  rows.push(...mcpServerContributionRows(source.mcpServers, t))
  rows.push(...chatAppContributionRows(source.chatApps, t))
  rows.push(...vmRecipeContributionRows(source.vmRecipes, t))
  return rows
}

/** Catalog types no named row (or command) covers, e.g. a disabled plugin's theme. */
export function uncoveredCatalogTypes(
  types: readonly PluginCatalogType[],
  rows: readonly PluginContribution[],
  hasCommands: boolean
): PluginCatalogType[] {
  const covered = new Set<PluginCatalogType>(
    rows.flatMap((row) => PLUGIN_CONTRIBUTION_POINT_POLICY[row.kind].catalogType ?? [])
  )
  if (hasCommands) {
    covered.add('instructions')
  }
  // Why: background code isn't something it adds; access covers it.
  return types.filter((type) => type !== 'worker' && !covered.has(type))
}
