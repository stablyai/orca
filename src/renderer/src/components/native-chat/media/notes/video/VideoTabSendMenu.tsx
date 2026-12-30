import { toast } from 'sonner'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import { ChevronDown } from 'lucide-react'
import { Suspense, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { DropdownMenuLateItemsFocus } from '@/components/ui/dropdown-menu-late-items-focus'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import { prepareVideoTabSend } from '@/components/editor/document-media/video-tab-send'
import { preventAgentSendTargetOutsideDismiss } from '@/components/browser-pane/annotate/delivery/prevent-agent-send-target-outside-dismiss'
import {
  hiddenCharacterRemovalNotice,
  stripHiddenPromptCharacters
} from '../../../../../../../shared/text/prompt-hidden-characters'
import type { NativeChatMediaViewerProps } from '../native-chat-media-viewer-props'
import type { NativeChatMediaNote } from '../native-chat-media-notes'
import { videoNotesText } from './video-tab-notes-text'

const ReviewNotesSendMenuContent = lazy(() =>
  import('@/components/editor/review-note-delivery/ReviewNotesSendMenuContent').then((module) => ({
    default: module.ReviewNotesSendMenuContent
  }))
)

export type VideoTabSendProps = {
  videoTab: NonNullable<NativeChatMediaViewerProps['videoTab']>
  notes: readonly NativeChatMediaNote[]
}

function sendTargets({ videoTab, notes }: VideoTabSendProps, close: () => void) {
  const { owner, filePath, worktreeId } = videoTab
  const state = useAppStore.getState()
  const { unifiedTabsByWorktree } = state
  const placement = editorTabWorkspace(unifiedTabsByWorktree, owner.tabId)
  const groupId = unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === owner.tabId)?.groupId
  const { text, removed } = stripHiddenPromptCharacters(videoNotesText(filePath, notes))
  const delivery = prepareVideoTabSend(owner, notes, close)
  return {
    removed,
    props: {
      ...delivery,
      worktreeId,
      groupId: groupId ?? state.activeGroupIdByWorktree[worktreeId] ?? '',
      prompt: text,
      canSendPrompt: () => {
        const current = useAppStore.getState()
        const now = editorTabWorkspace(current.unifiedTabsByWorktree, owner.tabId)
        if (!delivery.canSendPrompt() || now !== placement) {
          return false
        }
        return current.openFiles.some(
          (file) =>
            file.id === owner.fileId && file.worktreeId === worktreeId && file.filePath === filePath
        )
      }
    }
  }
}

export function VideoTabSendMenu({
  videoTab,
  notes,
  onClose
}: VideoTabSendProps & { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  const [menu, setMenu] = useState<ReturnType<typeof sendTargets> | null>(null)
  return (
    <DropdownMenu
      open={!!menu}
      onOpenChange={(open) => setMenu(open ? sendTargets({ videoTab, notes }, onClose) : null)}
    >
      <DropdownMenuTrigger asChild>
        <Button type="button" className="pointer-events-auto" size="sm">
          {t('mediaPreview.saveAndSend', 'Save & send notes')}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      {menu && (
        <DropdownMenuContent
          onKeyDown={(event) => event.stopPropagation()}
          onInteractOutside={preventAgentSendTargetOutsideDismiss}
          onPointerDownOutside={preventAgentSendTargetOutsideDismiss}
          align="end"
          className="min-w-[220px]"
        >
          {menu.removed && (
            <p className="max-w-[320px] px-2 py-1.5 text-xs text-muted-foreground">
              {hiddenCharacterRemovalNotice(menu.removed, t)}
            </p>
          )}
          <Suspense fallback={null}>
            <ReviewNotesSendMenuContent
              {...menu.props}
              onUnconfirmed={(id) => {
                menu.props.onUnconfirmed()
                toast.warning(
                  t(
                    'components.native-chat.writeNotice.sendOutcomeLost',
                    AGENT_SESSION_WRITE_NOTICE_COPY.sendOutcomeLost
                  ),
                  { id }
                )
              }}
            />
            <DropdownMenuLateItemsFocus />
          </Suspense>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}
