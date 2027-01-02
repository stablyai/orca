import { isPluginCommandInactiveFloatingWorkspaceAlias } from '@/lib/plugins/commands/plugin-command-floating-workspace'
import { Blocks, FilePlus, Globe } from 'lucide-react'
import {
  pinnedWebsiteDisplayUrl,
  pinnedWebsiteHost,
  websitePageKey,
  type PinnedWebsite
} from '#shared/browser/pinned-websites'
import { isWorkspaceScopedPluginContext } from '#shared/plugins/contributions/plugin-command-contribution'
import type {
  ActivePluginCommand,
  ActivePluginPanel
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { openPluginPage } from '@/components/plugins/pages/plugin-pages'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ActivePluginNewFile } from '@/store/plugins/file-creation/plugin-new-files'
import { useAppStore } from '@/store/index'
import { runWorkspaceAction, type CmdJQuickAction } from './quick-actions'
import { getWorkspaceScopedActionAvailability } from './quick-action-context'

/** A plugin's new-file types, created like New Markdown File in the active workspace. */
export function buildPluginNewFileQuickActions(
  newFiles: readonly ActivePluginNewFile[],
  t: Translate = translate
): CmdJQuickAction[] {
  return newFiles.map((newFile) => ({
    id: `plugin-new-file:${newFile.key}`,
    kind: 'action',
    title: newFile.title,
    description: t(
      'auto.components.cmd.j.pluginQuickActions.newFileDescription',
      'Create an untitled {{value0}} file in the active workspace.',
      { value0: newFile.extension }
    ),
    icon: FilePlus,
    verbKeywords: [
      newFile.title,
      newFile.extension,
      newFile.pluginName,
      t('auto.components.cmd.j.quick.actions.verbs.newFile', 'new file')
    ],
    isAvailable: getWorkspaceScopedActionAvailability,
    run: (ctx) =>
      runWorkspaceAction(ctx, (groupId) =>
        useAppStore.getState().openNewPluginFileInActiveWorkspace(newFile, groupId)
      )
  }))
}

/** Every pinned website, hidden ones too, so Search always finds it. */
export function buildWebsiteQuickActions(
  sites: readonly PinnedWebsite[],
  t: Translate = translate
): CmdJQuickAction[] {
  return sites.map((site) => ({
    id: `website:${site.id}`,
    kind: 'action',
    title: site.name,
    description: t('websites.searchDescription', 'Pinned website · {{address}}', {
      address: pinnedWebsiteDisplayUrl(site.url)
    }),
    icon: Globe,
    verbKeywords: [site.name, pinnedWebsiteHost(site.url)],
    isAvailable: () => ({ available: true }),
    run: async () => {
      void openPluginPage(websitePageKey(site.id))
      return { status: 'ok' }
    }
  }))
}

export function buildPluginPageQuickActions(
  pages: readonly ActivePluginPanel[],
  t: Translate = translate
): CmdJQuickAction[] {
  return pages.map((page) => ({
    id: `plugin-page:${page.tabKey}`,
    kind: 'action',
    title: page.title,
    description: t('pluginPages.description', '{{name}} plugin page', { name: page.pluginName }),
    icon: Blocks,
    verbKeywords: [page.title, page.pluginName],
    isAvailable: () => ({ available: true }),
    run: async () => {
      void openPluginPage(page.tabKey)
      return { status: 'ok' }
    }
  }))
}

export function buildPluginQuickActions(
  commands: readonly ActivePluginCommand[],
  floatingWorkspaceShortcutsActive = false,
  t: Translate = translate
): CmdJQuickAction[] {
  return commands
    .filter(
      (command) =>
        !isPluginCommandInactiveFloatingWorkspaceAlias(command, floatingWorkspaceShortcutsActive)
    )
    .map((command) => ({
      id: `plugin:${command.pluginKey}/${command.id}`,
      kind: 'action',
      title: command.title,
      description: t(
        'auto.components.cmd.j.pluginQuickActions.description',
        '{{value0}} plugin command',
        { value0: command.pluginName }
      ),
      icon: Blocks,
      verbKeywords: [
        command.title,
        command.pluginName,
        t('auto.components.cmd.j.pluginQuickActions.keyword', 'plugin command')
      ],
      isAvailable: (context) =>
        isWorkspaceScopedPluginContext(command.context) && !context.activeWorktreeId
          ? { available: false, reason: 'no-active-workspace' }
          : { available: true },
      run: async () => {
        await executePluginCommand(command, 'plugin-palette')
        return { status: 'ok' }
      }
    }))
}
