import { useLayoutEffect, useMemo, useRef } from 'react'
import { ArrowLeft, SquareArrowOutUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NativeChatView } from '@/components/native-chat/lazy-native-chat-view'
import { NativeChatComposerEditorOwner } from '@/components/native-chat/composer/editor/native-chat-composer-editor-owner'
import { NativeChatHostOutageOwner } from '@/components/native-chat/host-access/native-chat-host-outage-owner'
import { NativeChatPaneLifetime } from '@/components/native-chat/pane/ownership/native-chat-pane-lifetime'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'
import { useTranslate } from '@/i18n/use-translate'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  nativeChatPrimaryComposer,
  observeNativeChatPrimaryComposerIn
} from '@/store/native-chat/mounted-composers/native-chat-composer-destination'
import type { WorkerChatTab } from '@/lib/worker-chat-beside'

/** A worker's live chat in the side panel, so the chat that started it stays on screen. */
export function WorkerChatPane({
  tab,
  title,
  onBack,
  onOpenTab
}: {
  tab: WorkerChatTab
  title: string
  onBack: () => void
  onOpenTab: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const root = useRef<HTMLDivElement>(null)
  const owner = useAppStoreFields(workspaceOwnerKeys, (state) =>
    structuredAgentSessionOwnerForTab(state, tab)
  )
  const target = useMemo(() => structuredAgentSessionTargetForHost(owner), [owner])
  const conversation = `${owner}:${tab.entityId}`
  const viewTab = useMemo(
    () => ({ tabId: tab.id, worktreeId: tab.worktreeId, conversation }),
    [tab.id, tab.worktreeId, conversation]
  )
  useLayoutEffect(() => {
    const pane = root.current
    if (!pane) {
      return
    }
    // The clicked row is gone. With focus on the body, typing would land in the parent chat.
    pane.focus({ preventScroll: true })
    const focusReplyBox = (): void =>
      queueMicrotask(() => {
        if (document.activeElement === pane) {
          nativeChatPrimaryComposer(pane)?.handle.focus()
        }
      })
    // A chat opened before mounts its box ahead of this effect; a first open registers it later.
    focusReplyBox()
    return observeNativeChatPrimaryComposerIn(pane, focusReplyBox)
  }, [])
  const openTab = t('bots.activity.openInTab', 'Open in a tab')
  return (
    <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
      <div className="flex items-center gap-1 px-2 py-1 text-xs">
        <Button variant="ghost-muted" size="xs" onClick={onBack}>
          <ArrowLeft />
          {t('bots.activity.workers', 'Workers')}
        </Button>
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={openTab} onClick={onOpenTab}>
              <SquareArrowOutUpRight />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{openTab}</TooltipContent>
        </Tooltip>
      </div>
      {target ? (
        <div className="min-h-0 flex-1">
          <NativeChatViewTabContext value={viewTab}>
            <NativeChatPaneLifetime isVisible conversationKey={conversation}>
              <NativeChatHostOutageOwner target={target}>
                <NativeChatComposerEditorOwner>
                  <NativeChatView.WithFallback
                    fallback={null}
                    mode="structured"
                    tabId={tab.id}
                    sessionId={tab.entityId}
                    agent={tab.agentSessionAgent}
                    target={target}
                    isVisible
                    // The parent chat keeps the window's unfocused typing; keys inside this pane stay here.
                    isFocusedGroup={false}
                  />
                </NativeChatComposerEditorOwner>
              </NativeChatHostOutageOwner>
            </NativeChatPaneLifetime>
          </NativeChatViewTabContext>
        </div>
      ) : null}
    </div>
  )
}
