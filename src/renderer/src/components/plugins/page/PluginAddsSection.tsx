import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { isPluginCommandInactiveFloatingWorkspaceAlias } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import {
  boardAwareInactiveActionIds,
  isPluginCommandUnavailableBoardAlias,
  useWorkspaceBoardAvailable
} from '@/lib/plugins/commands/plugin-command-board-alias'
import { Fragment } from 'react'
import { isWorkspaceScopedPluginContext } from '../../../../../shared/plugins/contributions/plugin-command-contribution'
import {
  Blocks,
  Command,
  FileCode,
  FilePlus,
  Highlighter,
  Languages,
  Palette,
  PanelBottom,
  PanelRight,
  PenTool,
  Plug,
  Server,
  SquareTerminal,
  Type
} from 'lucide-react'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type { PluginMarketplaceHostInstallPreview } from '../../../../../preload/api/plugins/plugin-host-api'
import { formatKeybinding } from '../../../../../shared/keybindings/formatting'
import type { PluginCatalogType } from '../../../../../shared/plugins/catalog/plugin-catalog-release'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { usePluginLanguagePackStore } from '@/store/plugins/localization/plugin-language-packs'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginIconThemes } from '@/store/plugins/appearance/plugin-icon-themes'
import { usePluginSyntaxes } from '@/store/plugins/syntax/plugin-syntax-packs'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import { Button } from '../../ui/button'
import { revealPluginIconTheme } from '../state/plugin-try-action'
import { DetailRow, DetailSection } from './PluginDetailSections'
import { PluginContributionActionCommand } from './PluginContributionActionCommand'
import { PluginCommandReplacementRow } from './PluginCommandReplacementRow'
import { PluginContributionEventRow, usePluginWorkerEvents } from './PluginContributionActionEvents'
import { PluginContributionActionLanguage } from './PluginContributionActionLanguage'
import { PluginContributionActionPanel } from './PluginContributionActionPanel'
import { PluginContributionActionNewFile } from './PluginContributionActionNewFile'
import { collectActivePluginNewFiles } from '@/store/plugins/file-creation/plugin-new-files'
import { PluginContributionSyntaxHint } from './PluginContributionActionSyntax'
import {
  isPluginContributionLive,
  pluginCommandUnavailableReason
} from './plugin-contribution-action-availability'
import {
  effectivePluginCommandShortcutKeys,
  shadowedKeybindingTitles
} from '../presentation/plugin-keybinding-conflicts'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import type { PluginKeybindingActionId } from '../../../../../shared/keybindings/types'
import type { PluginContributionSummaryItem } from '../../../../../shared/plugins/contributions/plugin-contribution-summary'
import {
  describePluginContributions,
  summaryContributionSource,
  EMPTY_CONTRIBUTION_SOURCE,
  manifestContributionSource,
  uncoveredCatalogTypes,
  type PluginContribution,
  type PluginContributionKind
} from '../presentation/plugin-contributions'
import { useInstalledPluginContributions } from '../state/use-plugin-contribution-source'

function catalogTypeLabel(type: PluginCatalogType, t: Translate = translate): string {
  switch (type) {
    case 'interface-language':
      return t(
        'auto.components.settings.PluginDetailSections.typeLanguagePack',
        'Interface language'
      )
    case 'app-theme':
      return t('auto.components.settings.PluginDetailSections.typeAppTheme', 'App theme')
    case 'terminal-theme':
      return t('auto.components.settings.PluginDetailSections.typeTerminalTheme', 'Terminal theme')
    case 'icon-theme':
      return t('auto.components.settings.PluginDetailSections.typeIconTheme', 'File icon theme')
    case 'syntax':
      return t('auto.components.settings.PluginDetailSections.typeSyntax', 'Syntax highlighting')
    case 'instructions':
      return t(
        'auto.components.settings.PluginDetailSections.typeInstructions',
        'Agent instructions'
      )
    case 'panel':
      return t('auto.components.settings.PluginDetailSections.typePanel', 'Sidebar panel')
    case 'editor':
      return t('auto.components.settings.PluginDetailSections.customEditor', 'Editor')
    case 'worker':
      return t('auto.components.settings.PluginDetailSections.typeWorker', 'Background code')
  }
}

const CONTRIBUTION_ICON: Record<PluginContributionKind, React.ReactNode> = {
  themes: <Palette />,
  terminalThemes: <SquareTerminal />,
  iconThemes: <Blocks />,
  fonts: <Type />,
  syntaxes: <Highlighter />,
  languagePacks: <Languages />,
  panels: <PanelRight />,
  customEditors: <PenTool />,
  vmRecipes: <Server />,
  mcpServers: <Plug />,
  newFiles: <FilePlus />,
  statusBarItems: <PanelBottom />
}

type AddsCommand = {
  id: string
  title: string
  keybindings: readonly { key: string; when: string }[]
  /** The command's keybinding action, when the plugin key is known; a saved override replaces the declared keys at dispatch. */
  actionId?: PluginKeybindingActionId
  replaces?: string
  replacedBy?: string
  /** Set once the plugin is on, so the row can run it exactly as the palette would. */
  live?: ActivePluginCommand
}

function CommandRow({
  command,
  onOpenShortcuts
}: {
  command: AddsCommand
  onOpenShortcuts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const overrides = useAppStoreKey('keybindings')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const workspaceBoardAvailable = useWorkspaceBoardAvailable()
  const platform = getShortcutPlatform()
  // Why effective keys: a saved override for this command is what dispatch runs, even with no declared chord.
  const effectiveKeys = effectivePluginCommandShortcutKeys(
    command.keybindings.map((declared) => declared.key),
    command.actionId,
    overrides
  )
  const effectiveBinding = effectiveKeys[0]
  // Why by shown key: an override can show a chord whose declared scope differs from the first declared one.
  const displayedBinding = command.keybindings.find((declared) => declared.key === effectiveBinding)
  const shadowed = [
    ...new Set(
      effectiveKeys.flatMap((key) =>
        shadowedKeybindingTitles(
          key,
          platform,
          overrides,
          boardAwareInactiveActionIds(floatingWorkspaceShortcutsActive, workspaceBoardAvailable)
        )
      )
    )
  ]
  // An alias of an inactive floating action, or of a board this profile lacks, cannot run: no Run control.
  const runnable =
    command.live !== undefined &&
    !isPluginCommandInactiveFloatingWorkspaceAlias(
      command.live,
      floatingWorkspaceShortcutsActive
    ) &&
    !isPluginCommandUnavailableBoardAlias(command.live, workspaceBoardAvailable)
  const unavailableReason = command.live
    ? pluginCommandUnavailableReason(command.live, activeWorktreeId, t)
    : null
  return (
    <DetailRow
      icon={<Command />}
      title={command.title}
      detailTone={shadowed.length > 0 ? 'warning' : 'default'}
      detail={
        shadowed.length > 0 ? (
          <span className="flex flex-col items-start">
            {t(
              'auto.components.settings.PluginDetailSections.replaces',
              'Replaces your shortcut for {{value0}}',
              { value0: shadowed.join(', ') }
            )}
            <button
              type="button"
              className="mt-0.5 rounded-sm text-xs text-foreground underline underline-offset-2 outline-none hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={onOpenShortcuts}
            >
              {t(
                'auto.components.settings.PluginDetailSections.changeShortcuts',
                'Change in Shortcuts'
              )}
            </button>
          </span>
        ) : unavailableReason ? (
          unavailableReason
        ) : isWorkspaceScopedPluginContext(displayedBinding?.when) ? (
          t(
            'auto.components.settings.PluginKeybindingConsentPreview.worktree',
            'Only in a workspace'
          )
        ) : (
          t('auto.components.settings.PluginDetailSections.command', 'Command')
        )
      }
      trailing={
        effectiveBinding || runnable ? (
          <span className="flex items-center gap-2">
            {effectiveBinding ? (
              <ShortcutKeyCombo keys={formatKeybinding(effectiveBinding, platform)} />
            ) : null}
            {runnable && command.live ? (
              <PluginContributionActionCommand
                command={command.live}
                unavailableReason={unavailableReason}
              />
            ) : null}
          </span>
        ) : null
      }
    />
  )
}

/** The id a row's key carries after its kind, e.g. a syntax id, a locale or a panel index. */
function contributionRowId(row: PluginContribution): string {
  return row.key.slice(row.kind.length + 1)
}

/**
 * The "try it" control for a row, only while the plugin is on and Orca's live registration
 * (not the manifest) backs it, so the control never promises something that isn't there.
 */
function useContributionRowActions(
  plugin: PluginHostListEntry | null
): (row: PluginContribution) => React.ReactNode {
  const t = useTranslate()
  const syntaxes = usePluginSyntaxes()
  const languagePacks = usePluginLanguagePackStore((state) => state.entries)
  const iconThemes = usePluginIconThemes()
  if (!isPluginContributionLive(plugin)) {
    return () => null
  }
  return (row) => {
    const id = contributionRowId(row)
    switch (row.kind) {
      case 'syntaxes': {
        const syntax = syntaxes.find(
          (entry) => entry.id === id && entry.pluginKey === plugin.pluginKey
        )
        return syntax && row.tone !== 'destructive' ? (
          <PluginContributionSyntaxHint
            extensions={syntax.extensions}
            filenames={syntax.filenames}
          />
        ) : null
      }
      case 'languagePacks': {
        const pack = languagePacks.find(
          (entry) => entry.locale === id && entry.pluginKey === plugin.pluginKey
        )
        return pack ? <PluginContributionActionLanguage pack={pack} /> : null
      }
      case 'panels': {
        const panel = plugin.panels[Number(id)]
        return panel ? <PluginContributionActionPanel panel={panel} /> : null
      }
      case 'newFiles': {
        const newFile = collectActivePluginNewFiles([plugin])[Number(id)]
        return newFile ? <PluginContributionActionNewFile newFile={newFile} /> : null
      }
      case 'iconThemes': {
        const theme = iconThemes.find(
          (entry) => entry.id === id && entry.pluginKey === plugin.pluginKey
        )
        return theme ? (
          <Button
            variant="outline"
            size="xs"
            onClick={() =>
              revealPluginIconTheme(() =>
                useAppStore.getState().updateSettings({ pluginIconTheme: theme.id })
              )
            }
          >
            {t('auto.components.settings.pluginInstallAction.tryIt', 'Try it')}
          </Button>
        ) : null
      }
      case 'themes':
      case 'terminalThemes':
      case 'fonts':
      case 'customEditors':
      case 'vmRecipes':
      case 'mcpServers':
      case 'statusBarItems':
        // Themes have "Use now" above; fonts are picked in Settings; the rest has nothing to try here.
        return null
    }
  }
}

/**
 * Each named thing the plugin adds. An installed plugin reads Orca's live registrations, or its
 * manifest while it's off or under review; a catalog plugin reads its fetched manifest. Catalog
 * types fill in whatever neither names (a manifest that couldn't be read).
 */
export function PluginAddsSection({
  plugin,
  preview,
  summary,
  themePreview,
  types,
  onOpenShortcuts
}: {
  plugin: PluginHostListEntry | null
  preview: PluginMarketplaceHostInstallPreview | null
  /** The catalog's summary, checked against the manifest at install; paints before preview. */
  summary: readonly PluginContributionSummaryItem[] | undefined
  themePreview: readonly { label: string; base: 'light' | 'dark' }[] | undefined
  types: readonly PluginCatalogType[]
  onOpenShortcuts: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const installedSource = useInstalledPluginContributions(plugin)
  // Why the summary over the preview: same names, known at first paint, so rows never appear late.
  const source = plugin
    ? installedSource
    : summary
      ? {
          ...summaryContributionSource(summary, themePreview),
          // The fetched manifest's servers are what install binds, so they show what will run.
          ...(preview
            ? { mcpServers: manifestContributionSource(preview.manifest).mcpServers }
            : {})
        }
      : preview
        ? manifestContributionSource(preview.manifest)
        : EMPTY_CONTRIBUTION_SOURCE
  const previewCommands = preview?.manifest.contributes.commands.map((command) => ({
    id: command.id,
    title: command.title,
    actionId: pluginCommandKeybindingActionId(preview.pluginKey, command.id),
    replaces: command.replaces,
    keybindings: preview.manifest.contributes.keybindings
      .filter((binding) => binding.command === command.id)
      .map((binding) => ({ key: binding.key, when: binding.when ?? 'global' }))
  }))
  const rowAction = useContributionRowActions(plugin)
  const events = usePluginWorkerEvents(plugin)
  const installedPluginKey = plugin?.pluginKey
  const commands: AddsCommand[] =
    plugin?.commands.map((command) => ({
      ...command,
      ...(installedPluginKey
        ? { actionId: pluginCommandKeybindingActionId(installedPluginKey, command.id) }
        : {}),
      ...(isPluginContributionLive(plugin)
        ? { live: { ...command, pluginKey: plugin.pluginKey, pluginName: plugin.name } }
        : {})
    })) ??
    (summary
      ? summary
          .filter((item) => item.kind === 'commands')
          .map(
            (item, index) =>
              // Why by position: the summary lists commands in manifest order, without ids.
              previewCommands?.[index] ?? {
                id: `summary-${index}`,
                title: item.name,
                keybindings: []
              }
          )
      : previewCommands) ??
    []
  const rows = describePluginContributions(source, t, intlLocale)
  // Why: a fetched manifest or a catalog summary is exact, so its types add nothing.
  const fallbackTypes =
    (preview || summary) && !plugin ? [] : uncoveredCatalogTypes(types, rows, commands.length > 0)
  const total = rows.length + commands.length + events.length + fallbackTypes.length
  if (total === 0) {
    return null
  }
  return (
    <DetailSection
      title={t('auto.components.settings.PluginDetailSections.adds', 'Adds to Orca')}
      count={String(total)}
    >
      {rows.map((row) => (
        <DetailRow
          key={row.key}
          icon={CONTRIBUTION_ICON[row.kind]}
          title={row.title}
          detail={row.detail}
          detailTone={row.tone}
          trailing={rowAction(row)}
        />
      ))}
      {commands.map((command) => (
        <Fragment key={command.id}>
          <CommandRow command={command} onOpenShortcuts={onOpenShortcuts} />
          {command.replaces ? (
            <PluginCommandReplacementRow command={{ ...command, replaces: command.replaces }} />
          ) : null}
        </Fragment>
      ))}
      {events.map((event) => (
        <PluginContributionEventRow key={`event:${event}`} event={event} />
      ))}
      {fallbackTypes.map((type) => (
        <DetailRow key={type} icon={<FileCode />} title={catalogTypeLabel(type, t)} />
      ))}
    </DetailSection>
  )
}
