import { useCallback, useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useMeasuredWidth } from '@/components/right-sidebar/layout/right-sidebar-measured-width'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { useAppStore } from '@/store'
import {
  ensurePluginPanelsLoaded,
  fromPlugin,
  isLivePlugin,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { matchesPluginEditorAction } from '../../../../../shared/plugins/contributions/plugin-editor-action-contribution'
import { PluginDeclarativeIconGlyph } from '../declarative/plugin-declarative-icons'
import { pluginEditorSnapshot } from './plugin-active-editor'

const ACTION_SIZE = 24
const ACTION_GAP = 2
const ACTION_PITCH = ACTION_SIZE + ACTION_GAP

export function PluginEditorActions({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const [limit, setLimit] = useState(0)
  const measure = useMeasuredWidth(
    useCallback((width: number | null) => {
      setLimit(Math.floor(((width ?? 0) + ACTION_GAP) / ACTION_PITCH))
    }, [])
  )
  useEffect(ensurePluginPanelsLoaded, [])
  const available = plugins.filter(
    (plugin) =>
      isLivePlugin(plugin) &&
      plugin.editorActions?.length &&
      plugin.capabilities.some(({ kind }) => kind === 'workspace:read')
  )
  const editor = useAppStore(
    useShallow((state) => {
      if (!available.length || !state.settings?.pluginSystemEnabled) {
        return null
      }
      const snapshot = pluginEditorSnapshot(state)
      return snapshot?.worktreeId === worktreeId ? snapshot.editor : null
    })
  )
  if (!editor) {
    return null
  }
  const actions = available
    .flatMap((plugin) =>
      (plugin.editorActions ?? []).flatMap((action, index) => {
        if (!matchesPluginEditorAction(action, editor)) {
          return []
        }
        const command = plugin.commands.find(
          (entry) => entry.id === action.command && entry.handler.type === 'worker'
        )
        return command
          ? [{ key: `${plugin.pluginKey}/${index}`, action, command: fromPlugin(plugin, command) }]
          : []
      })
    )
    .sort(
      (a, b) => Number(b.action.group === 'navigation') - Number(a.action.group === 'navigation')
    )
  if (!actions.length) {
    return null
  }
  return (
    <div
      ref={measure}
      data-plugin-editor-actions=""
      className="flex min-w-0 items-center justify-end gap-0.5 overflow-hidden"
      style={{ width: actions.length * ACTION_PITCH - ACTION_GAP }}
    >
      {actions.slice(0, limit).map(({ key, action, command }) => (
        <Tooltip key={key}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost-muted-inset"
              size="icon-xs"
              aria-label={action.title}
              onClick={() => {
                const current = pluginEditorSnapshot(useAppStore.getState())
                if (
                  current?.worktreeId !== worktreeId ||
                  current.editor.path !== editor.path ||
                  !matchesPluginEditorAction(action, current.editor)
                ) {
                  return
                }
                const { path, languageId } = current.editor
                void executePluginCommand(command, 'plugin-palette', { path, languageId }).catch(
                  () => {
                    toast.error(
                      translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.')
                    )
                  }
                )
              }}
            >
              <PluginDeclarativeIconGlyph name={action.icon} className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {action.title} · {command.pluginName}
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}
