import { useMemo, type ReactElement } from 'react'
import { ExternalLink, Maximize2, Minimize2, Replace } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { createChatSplitCatalogSelector } from './chat-split-catalog'
import { useChatSplitStore } from './chat-split-state'
import { focusChatSplitPane } from './chat-split-activation'
import { openChatSplitPaneInProject, placeChatInWorkbench } from './chat-split-placement'
import { resolveChatSplitTab } from './chat-split-reference'

export function ChatSplitPaneMenu({
  paneId,
  children
}: {
  paneId: string
  children: ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  const split = useChatSplitStore((state) => state.snapshot)
  const selectChoices = useMemo(() => createChatSplitCatalogSelector(), [])
  const choices = useAppStore(selectChoices)
  const reference = split.panes.find((pane) => pane.id === paneId)?.reference
  const available = useAppStore((state) =>
    Boolean(reference && resolveChatSplitTab(state, reference))
  )
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() => {
            useChatSplitStore.getState().toggleMaximize(paneId)
            focusChatSplitPane(paneId)
          }}
        >
          {split.maximizedPane === paneId ? <Minimize2 /> : <Maximize2 />}
          {split.maximizedPane === paneId
            ? t('chatSplit.restore', 'Restore panels')
            : t('chatSplit.maximize', 'Maximize panel')}
        </ContextMenuItem>
        <ContextMenuItem disabled={!available} onSelect={() => openChatSplitPaneInProject(paneId)}>
          <ExternalLink />
          {t('chatSplit.openOriginal', 'Open in original project')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={choices.length === 0}>
            <Replace />
            {t('chatSplit.replaceThisPanel', 'Replace this panel')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <div className="max-h-80 overflow-y-auto scrollbar-sleek">
              {choices.map((choice) => (
                <ContextMenuItem
                  key={choice.key}
                  disabled={split.panes.some(
                    (pane) =>
                      pane.id !== paneId &&
                      pane.reference?.worktreeId === choice.reference.worktreeId &&
                      pane.reference.executionHostId === choice.reference.executionHostId
                  )}
                  onSelect={() => {
                    placeChatInWorkbench(choice.reference, paneId)
                  }}
                >
                  {choice.project} · {choice.title}
                </ContextMenuItem>
              ))}
            </div>
          </ContextMenuSubContent>
        </ContextMenuSub>
      </ContextMenuContent>
    </ContextMenu>
  )
}
