import React, { Suspense, useMemo, useRef, useState } from 'react'
import { EyeOff, Quote, Send, X } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { track } from '@/diagnostics/telemetry/telemetry'
import type { NotesSendDeliveryOutcome } from '@/components/editor/review-note-delivery/ReviewNotesSendMenuContent'
import { preventAgentSendTargetOutsideDismiss } from '@/components/browser-pane/annotate/delivery/prevent-agent-send-target-outside-dismiss'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { hiddenCharacterRemovalNotice } from '../../../../../shared/text/prompt-hidden-characters'
import type { CustomEditorSelection } from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
import { formatCustomEditorPrompt, shouldClearSubmittedDraft } from './custom-editor-prompt'

const ReviewNotesSendMenuContent = lazy(() =>
  import('@/components/editor/review-note-delivery/ReviewNotesSendMenuContent').then((module) => ({
    default: module.ReviewNotesSendMenuContent
  }))
)

const trackOutcome =
  (action: 'send' | 'add_to_chat'): NotesSendDeliveryOutcome =>
  (target, status) =>
    track(
      'custom_editor_prompt_outcome',
      status === 'sent'
        ? { action, target, result: 'success' }
        : { action, target, result: 'failed', failure_reason: status }
    )
const reportAddOutcome = trackOutcome('add_to_chat')
const reportSendOutcome = trackOutcome('send')

/** Host-owned prompt bar below an opted-in custom editor (`agentPrompt: true`). */
export function CustomEditorPromptBar({
  worktreeId,
  relativePath,
  selection,
  onClearSelection
}: {
  worktreeId: string
  relativePath: string
  selection: CustomEditorSelection | null
  onClearSelection: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [instruction, setInstruction] = useState('')
  const [draftRevision, setDraftRevision] = useState(0)
  const draftRevisionRef = useRef(0)
  const [sendMenuOpen, setSendMenuOpen] = useState(false)
  const [addMenuOpen, setAddMenuOpen] = useState(false)

  const updateInstruction = (next: string): void => {
    draftRevisionRef.current += 1
    setDraftRevision(draftRevisionRef.current)
    setInstruction(next)
  }

  const groupId = useAppStoreFields(
    ['activeGroupIdByWorktree', 'groupsByWorktree'],
    (state) =>
      state.activeGroupIdByWorktree[worktreeId] ?? state.groupsByWorktree[worktreeId]?.[0]?.id ?? ''
  )

  const { prompt, selectionLabel, hasInstruction, hiddenCharactersRemoved } = useMemo(
    () => formatCustomEditorPrompt({ relativePath, selection, instruction }),
    [relativePath, selection, instruction]
  )

  const canSend = hasInstruction && prompt.length > 0
  const canAddToChat = prompt.length > 0
  const placeholder = t(
    'auto.components.editor.CustomEditorPromptBar.placeholder',
    'Describe a change...'
  )
  const renderMenuContent = (
    mode: 'add-to-chat' | 'send',
    onDeliveryOutcome: NotesSendDeliveryOutcome,
    onPromptDelivered?: () => void
  ): React.JSX.Element => (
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
          mode={mode}
          promptDelivery={mode === 'send' ? 'submit-after-ready' : undefined}
          launchSource="notes_send"
          onDeliveryOutcome={onDeliveryOutcome}
          onPromptDelivered={onPromptDelivered}
        />
      </Suspense>
    </DropdownMenuContent>
  )

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-border bg-background px-2.5 py-1.5"
      data-testid="custom-editor-prompt-bar"
    >
      {selection && selectionLabel ? (
        <span
          className="inline-flex max-w-[240px] items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 text-xs text-foreground"
          title={selectionLabel}
        >
          <span className="truncate">{selectionLabel}</span>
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
        onChange={(event) => updateInstruction(event.target.value)}
        onKeyDown={(event) => {
          if (
            !isImeOwnedKeyboardEvent(event) &&
            event.key === 'Enter' &&
            !event.shiftKey &&
            canSend
          ) {
            event.preventDefault()
            setSendMenuOpen(true)
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-7 min-w-[160px] flex-1 rounded-sm bg-transparent px-1 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <div className="flex shrink-0 items-center gap-1">
        <DropdownMenu modal={false} open={addMenuOpen} onOpenChange={setAddMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost-muted" size="toolbar" disabled={!canAddToChat}>
              <Quote className="size-3.5" />
              {t('components.native-chat.addSelectionToChat', 'Add to chat')}
            </Button>
          </DropdownMenuTrigger>
          {addMenuOpen ? renderMenuContent('add-to-chat', reportAddOutcome) : null}
        </DropdownMenu>
        <DropdownMenu modal={false} open={sendMenuOpen} onOpenChange={setSendMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="secondary" size="toolbar" disabled={!canSend}>
              <Send className="size-3.5" />
              {t('auto.components.editor.CustomEditorPromptBar.send', 'Send')}
            </Button>
          </DropdownMenuTrigger>
          {sendMenuOpen
            ? renderMenuContent('send', reportSendOutcome, () => {
                if (shouldClearSubmittedDraft(draftRevision, draftRevisionRef.current)) {
                  updateInstruction('')
                }
              })
            : null}
        </DropdownMenu>
      </div>
    </div>
  )
}
