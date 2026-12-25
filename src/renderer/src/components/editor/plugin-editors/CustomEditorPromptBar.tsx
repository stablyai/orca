import React, { Suspense, useMemo, useState, useSyncExternalStore } from 'react'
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
import type { CustomEditorHost } from './plugin-custom-editor-host-types'
import * as customPrompt from './custom-editor-prompt'

const ReviewNotesSendMenuContent = lazy(() =>
  import('@/components/editor/review-note-delivery/ReviewNotesSendMenuContent').then((m) => ({
    default: m.ReviewNotesSendMenuContent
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
const reportOutcome = { 'add-to-chat': trackOutcome('add_to_chat'), send: trackOutcome('send') }

/** Host-owned prompt bar below an opted-in custom editor (`agentPrompt: true`). */
export function CustomEditorPromptBar({
  worktreeId,
  relativePath,
  selectionStore
}: {
  worktreeId: string
  relativePath: string
  selectionStore: Pick<CustomEditorHost, 'getSelection' | 'subscribeSelection' | 'clearSelection'>
}): React.JSX.Element {
  const t = useTranslate()
  const selection = useSyncExternalStore(
    selectionStore.subscribeSelection,
    selectionStore.getSelection
  )
  const [draft, setDraft] = useState({ text: '', revision: 0 })
  const [openMenu, setOpenMenu] = useState<'add-to-chat' | 'send' | null>(null)
  const groupId = useAppStoreFields(
    ['activeGroupIdByWorktree', 'groupsByWorktree'],
    (s) => s.activeGroupIdByWorktree[worktreeId] ?? s.groupsByWorktree[worktreeId]?.[0]?.id ?? ''
  )
  const draftPart = useMemo(() => customPrompt.sanitizeDraft(draft.text), [draft.text])
  const labelPart = useMemo(() => customPrompt.sanitizeSelectionLabel(selection), [selection])
  const menuOpen = openMenu !== null
  const assembled = useMemo(
    () =>
      menuOpen ? customPrompt.assemblePrompt(relativePath, selection, draftPart, labelPart) : null,
    [menuOpen, relativePath, selection, draftPart, labelPart]
  )
  const selectionLabel = labelPart.text
  const canSend = draftPart.text.length > 0
  const placeholder = t(
    'auto.components.editor.CustomEditorPromptBar.placeholder',
    'Describe a change...'
  )
  const clearSubmittedDraft = (): void =>
    setDraft((prev) =>
      customPrompt.shouldClearSubmittedDraft(draft.revision, prev.revision)
        ? { text: '', revision: prev.revision + 1 }
        : prev
    )

  const renderMenu = (mode: 'add-to-chat' | 'send'): React.JSX.Element => {
    const isSend = mode === 'send'
    const isOpen = openMenu === mode
    return (
      <DropdownMenu
        modal={false}
        open={isOpen}
        onOpenChange={(open) => setOpenMenu((cur) => (open ? mode : cur === mode ? null : cur))}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={isSend ? 'secondary' : 'ghost-muted'}
            size="toolbar"
            disabled={isSend ? !canSend : !canSend && !selectionLabel}
          >
            {isSend ? <Send className="size-3.5" /> : <Quote className="size-3.5" />}
            {isSend
              ? t('auto.components.editor.CustomEditorPromptBar.send', 'Send')
              : t('components.native-chat.addSelectionToChat', 'Add to chat')}
          </Button>
        </DropdownMenuTrigger>
        {isOpen ? (
          <DropdownMenuContent
            align="end"
            side="top"
            sideOffset={6}
            className="min-w-[220px]"
            onInteractOutside={preventAgentSendTargetOutsideDismiss}
            onPointerDownOutside={preventAgentSendTargetOutsideDismiss}
          >
            {assembled?.hiddenCharactersRemoved ? (
              <p className="flex max-w-[320px] items-start gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                <EyeOff aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                {hiddenCharacterRemovalNotice(assembled.hiddenCharactersRemoved, t)}
              </p>
            ) : null}
            <Suspense fallback={null}>
              <ReviewNotesSendMenuContent
                worktreeId={worktreeId}
                groupId={groupId}
                prompt={assembled?.prompt ?? ''}
                mode={mode}
                promptDelivery={isSend ? 'submit-after-ready' : undefined}
                launchSource="notes_send"
                onDeliveryOutcome={reportOutcome[mode]}
                onPromptDelivered={isSend ? clearSubmittedDraft : undefined}
              />
            </Suspense>
          </DropdownMenuContent>
        ) : null}
      </DropdownMenu>
    )
  }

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
            onClick={selectionStore.clearSelection}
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
        value={draft.text}
        onChange={(e) => setDraft((p) => ({ text: e.target.value, revision: p.revision + 1 }))}
        onKeyDown={(e) => {
          if (!isImeOwnedKeyboardEvent(e) && e.key === 'Enter' && !e.shiftKey && canSend) {
            e.preventDefault()
            setOpenMenu('send')
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-7 min-w-[160px] flex-1 rounded-sm bg-transparent px-1 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <div className="flex shrink-0 items-center gap-1">
        {renderMenu('add-to-chat')}
        {renderMenu('send')}
      </div>
    </div>
  )
}
