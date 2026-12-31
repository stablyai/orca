import { useLayoutEffect, useRef } from 'react'
import { CornerDownLeft, Trash2, X } from 'lucide-react'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type {
  KeybindingOverrides,
  KeybindingPlatform,
  TerminalShortcutPolicy
} from '#shared/keybindings/types'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { ComposerPosition } from './terminal-selection-comment-geometry'
import type { TerminalSelectionCommentDraft } from './terminal-selection-comment-model'
import { resolveComposerKeyIntent } from './terminal-selection-comment-policy'

type TerminalSelectionCommentComposerProps = {
  draft: TerminalSelectionCommentDraft
  position: ComposerPosition
  keybindings: KeybindingOverrides | undefined
  terminalShortcutPolicy: TerminalShortcutPolicy
  hasTerminalSelection: () => boolean
  onChange: (text: string) => void
  onCommit: () => void
  onClose: (restoreTerminalFocus: boolean) => void
  onDelete: () => void
  onCopyTerminalSelection: (closeEmptyDraft: boolean) => void
}

function resizeTextarea(textarea: HTMLTextAreaElement): void {
  textarea.style.height = 'auto'
  textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`
}

export function TerminalSelectionCommentComposer({
  draft,
  position,
  keybindings,
  terminalShortcutPolicy,
  hasTerminalSelection,
  onChange,
  onCommit,
  onClose,
  onDelete,
  onCopyTerminalSelection
}: TerminalSelectionCommentComposerProps): React.JSX.Element {
  const t = useTranslate()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const draftIdentity = draft.mode === 'edit' ? `edit:${draft.commentId}` : `create:${draft.quote}`

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    resizeTextarea(textarea)
    textarea.focus({ preventScroll: true })
    const length = textarea.value.length
    textarea.setSelectionRange(length, length)
  }, [draftIdentity])

  const trimmed = draft.text.trim()
  const showDeleteControl = draft.mode === 'edit' || trimmed.length > 0
  const quotePreview = draft.quote.replace(/\s+/g, ' ').trim()
  const deleteLabel =
    draft.mode === 'edit'
      ? t('components.terminalSelectionComments.deleteComment', 'Delete comment')
      : t('components.terminalSelectionComments.discardDraft', 'Discard comment')
  const closeLabel = t('components.terminalSelectionComments.closeField', 'Close comment field')
  const placeholder = t(
    'components.terminalSelectionComments.placeholder',
    'Type or dictate a comment...'
  )

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label={t(
        'components.terminalSelectionComments.composerLabel',
        'Comment on selected text'
      )}
      data-terminal-selection-comments-ui=""
      data-focus-behavior="passive"
      data-overlay-focus-scope="parent"
      className="absolute z-40 w-72 max-w-[calc(100%-1rem)] rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-floating"
      style={{ left: position.left, top: position.top }}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onBlur={(event) => {
        const nextFocus = event.relatedTarget
        if (nextFocus instanceof Node && rootRef.current?.contains(nextFocus)) {
          return
        }
        onClose(false)
      }}
    >
      <div className="mb-1.5 flex items-center gap-1">
        <span
          className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground"
          title={draft.quote}
        >
          {quotePreview}
        </span>
        {showDeleteControl ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={deleteLabel}
                onClick={onDelete}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {deleteLabel}
            </TooltipContent>
          </Tooltip>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={closeLabel}
              onClick={() => onClose(true)}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <ImeTextarea
        ref={textareaRef}
        rows={2}
        value={draft.text}
        placeholder={placeholder}
        aria-label={t(
          'components.terminalSelectionComments.inputAriaLabel',
          'Comment for selected terminal text'
        )}
        className="w-full resize-none rounded-md border border-border bg-input px-2 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onChange={(event) => {
          onChange(event.target.value)
          resizeTextarea(event.currentTarget)
        }}
        onKeyDown={(event) => {
          const textarea = event.currentTarget
          const rawPlatform = getShortcutPlatform()
          const platform: KeybindingPlatform =
            rawPlatform === 'darwin' ? 'darwin' : rawPlatform === 'win32' ? 'win32' : 'linux'
          const matchesCopy = keybindingMatchesAction(
            'terminal.copySelection',
            event.nativeEvent,
            platform,
            keybindings,
            { context: 'terminal', terminalShortcutPolicy }
          )
          const intent = resolveComposerKeyIntent({
            key: event.key,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            isComposing: event.nativeEvent.isComposing,
            platform,
            hasComposerTextSelection:
              (textarea.selectionStart ?? 0) !== (textarea.selectionEnd ?? 0),
            hasDraftText: trimmed.length > 0,
            hasTerminalSelection: hasTerminalSelection(),
            matchesCopyKeybinding: matchesCopy
          })
          if (intent.type === 'ignore') {
            return
          }
          if (intent.type === 'copyTerminalSelection') {
            event.preventDefault()
            event.stopPropagation()
            onCopyTerminalSelection(intent.closeEmptyDraft)
            return
          }
          if (intent.type === 'closePreservingDraft') {
            event.preventDefault()
            event.stopPropagation()
            onClose(true)
            return
          }
          if (intent.type === 'commit') {
            event.preventDefault()
            event.stopPropagation()
            onCommit()
          }
        }}
      />
      <div className="mt-1.5 flex items-center justify-end gap-1">
        <Button type="button" variant="default" size="xs" onClick={onCommit}>
          {draft.mode === 'edit'
            ? t('components.terminalSelectionComments.saveEdit', 'Save')
            : t('components.terminalSelectionComments.addComment', 'Comment')}
          <CornerDownLeft className="size-3" />
        </Button>
      </div>
    </div>
  )
}
