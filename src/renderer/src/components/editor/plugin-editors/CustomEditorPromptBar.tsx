import React, { Suspense, useMemo, useState } from 'react'
import { EyeOff, Quote, Send, X } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { preventAgentSendTargetOutsideDismiss } from '@/components/browser-pane/annotate/delivery/prevent-agent-send-target-outside-dismiss'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { hiddenCharacterRemovalNotice } from '../../../../../shared/text/prompt-hidden-characters'
import type { CustomEditorSelection } from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
import { formatCustomEditorPrompt } from './custom-editor-prompt'

const ReviewNotesSendMenuContent = lazy(() =>
  import('@/components/editor/review-note-delivery/ReviewNotesSendMenuContent').then((module) => ({
    default: module.ReviewNotesSendMenuContent
  }))
)

type CustomEditorPromptBarProps = {
  worktreeId: string
  relativePath: string
  selection: CustomEditorSelection | null
  onClearSelection: () => void
}

/** Host-owned prompt bar below an opted-in custom editor (`agentPrompt: true`). */
export function CustomEditorPromptBar({
  worktreeId,
  relativePath,
  selection,
  onClearSelection
}: CustomEditorPromptBarProps): React.JSX.Element {
  const t = useTranslate()
  const [instruction, setInstruction] = useState('')
  const [sendMenuOpen, setSendMenuOpen] = useState(false)
  const [addMenuOpen, setAddMenuOpen] = useState(false)

  const groupId = useAppStore(
    (state) =>
      state.activeGroupIdByWorktree[worktreeId] ?? state.groupsByWorktree[worktreeId]?.[0]?.id ?? ''
  )

  const { prompt, hiddenCharactersRemoved } = useMemo(
    () => formatCustomEditorPrompt({ relativePath, selection, instruction }),
    [relativePath, selection, instruction]
  )

  const hasInstruction = instruction.trim().length > 0
  const canSend = hasInstruction && prompt.length > 0
  const canAddToChat = prompt.length > 0

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-border bg-background px-2.5 py-1.5"
      data-testid="custom-editor-prompt-bar"
    >
      {selection ? (
        <span
          className="inline-flex max-w-[240px] items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 text-xs text-foreground"
          title={selection.label}
        >
          <span className="truncate">{selection.label}</span>
          <button
            type="button"
            onClick={onClearSelection}
            aria-label={t(
              'auto.components.editor.CustomEditorPromptBar.clearSelection',
              'Clear selection'
            )}
            className="shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <X className="size-3" />
          </button>
        </span>
      ) : null}
      <input
        type="text"
        value={instruction}
        onChange={(event) => setInstruction(event.target.value)}
        onKeyDown={(event) => {
          if (isImeOwnedKeyboardEvent(event)) {
            return
          }
          if (event.key === 'Enter' && !event.shiftKey && canSend) {
            event.preventDefault()
            setSendMenuOpen(true)
          }
        }}
        placeholder={t(
          'auto.components.editor.CustomEditorPromptBar.placeholder',
          'Describe a change...'
        )}
        aria-label={t(
          'auto.components.editor.CustomEditorPromptBar.placeholder',
          'Describe a change...'
        )}
        className="h-7 min-w-[160px] flex-1 bg-transparent px-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
      />
      <div className="flex shrink-0 items-center gap-1">
        <DropdownMenu modal={false} open={addMenuOpen} onOpenChange={setAddMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!canAddToChat}
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Quote className="size-3.5" />
              {t('components.native-chat.addSelectionToChat', 'Add to chat')}
            </Button>
          </DropdownMenuTrigger>
          {addMenuOpen ? (
            <DropdownMenuContent
              align="end"
              side="top"
              sideOffset={6}
              className="min-w-[220px]"
              onInteractOutside={preventAgentSendTargetOutsideDismiss}
              onPointerDownOutside={preventAgentSendTargetOutsideDismiss}
            >
              {hiddenCharactersRemoved ? (
                <p className="flex max-w-[320px] items-start gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                  <EyeOff aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {hiddenCharacterRemovalNotice(hiddenCharactersRemoved, t)}
                </p>
              ) : null}
              <Suspense fallback={null}>
                <ReviewNotesSendMenuContent
                  worktreeId={worktreeId}
                  groupId={groupId}
                  prompt={prompt}
                  mode="add-to-chat"
                  launchSource="notes_send"
                />
              </Suspense>
            </DropdownMenuContent>
          ) : null}
        </DropdownMenu>
        <DropdownMenu modal={false} open={sendMenuOpen} onOpenChange={setSendMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canSend}
              className="h-7 gap-1 px-2.5 text-xs"
            >
              <Send className="size-3.5" />
              {t('auto.components.editor.CustomEditorPromptBar.send', 'Send')}
            </Button>
          </DropdownMenuTrigger>
          {sendMenuOpen ? (
            <DropdownMenuContent
              align="end"
              side="top"
              sideOffset={6}
              className="min-w-[220px]"
              onInteractOutside={preventAgentSendTargetOutsideDismiss}
              onPointerDownOutside={preventAgentSendTargetOutsideDismiss}
            >
              {hiddenCharactersRemoved ? (
                <p className="flex max-w-[320px] items-start gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                  <EyeOff aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {hiddenCharacterRemovalNotice(hiddenCharactersRemoved, t)}
                </p>
              ) : null}
              <Suspense fallback={null}>
                <ReviewNotesSendMenuContent
                  worktreeId={worktreeId}
                  groupId={groupId}
                  prompt={prompt}
                  mode="send"
                  promptDelivery="submit-after-ready"
                  launchSource="notes_send"
                  onPromptDelivered={() => setInstruction('')}
                />
              </Suspense>
            </DropdownMenuContent>
          ) : null}
        </DropdownMenu>
      </div>
    </div>
  )
}
