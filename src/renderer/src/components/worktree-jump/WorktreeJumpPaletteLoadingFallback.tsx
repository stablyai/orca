import React, { useCallback, useEffect, useRef, useState } from 'react'
import * as DialogPrimitive from 'radix-ui/dialog'
import { Search } from 'lucide-react'
import { nonLatinCmdkVimLetter } from '@/components/ui/command-vim-keys'
import { DialogOverlay } from '@/components/ui/dialog'
import { usePortalContainer } from '@/components/ui/portal-container-context'
import { useTranslate } from '@/i18n/use-translate'
import { handleImeOverlayEscape } from '@/lib/text-input/ime/ime-overlay-escape'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useImeTextFieldProps } from '@/lib/text-input/ime/ime-text-field'
import {
  beginCmdJLoadingSession,
  capturePendingCmdJPreviousFocus,
  clearPendingCmdJLoadingState,
  enqueuePendingCmdJEarlyGesture,
  peekPendingCmdJPreviousFocus,
  setPendingCmdJLoadingInput
} from '@/lib/workspace/search/palette/cmd-j-row-index-jump'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { WorktreeJumpPaletteLoadingSkeleton } from './rows/worktree-jump-palette-loading-skeleton'

const BOT_SCOPE_TRIGGERS = new Set(['@', '＠'])
const EARLY_RESULT_KEYS = new Set([
  'Enter',
  'ArrowDown',
  'ArrowUp',
  'Home',
  'End',
  'PageDown',
  'PageUp'
])
const VIM_NAV_KEYS = new Set(['n', 'j', 'p', 'k'])

function isEarlyPaletteGesture(event: React.KeyboardEvent<HTMLInputElement>): boolean {
  if (EARLY_RESULT_KEYS.has(event.key)) {
    return true
  }
  return (
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    (VIM_NAV_KEYS.has(event.key.toLowerCase()) || nonLatinCmdkVimLetter(event) !== null)
  )
}

/** Focus-owning palette shell matching CommandDialog geometry, input, skeleton, and footer so cold Cmd+J never jumps or drops early keystrokes. */
export function WorktreeJumpPaletteLoadingFallback(): React.JSX.Element {
  const t = useTranslate()
  const closeModal = appStoreActions.closeModal
  const portalContainer = usePortalContainer()
  const inputRef = useRef<HTMLInputElement>(null)
  const seededQuery = useAppStoreFields(['activeModal', 'modalData'], (state) => {
    const seed = state.activeModal === 'worktree-palette' ? state.modalData.query : undefined
    return typeof seed === 'string' ? seed : ''
  })
  const [query, setQuery] = useState(seededQuery)
  const enteredBotScopeRef = useRef(false)
  // Capture the focus target before Radix opens and moves focus into the fallback input.
  const [preOpenFocus] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' &&
    document.activeElement instanceof HTMLElement &&
    document.activeElement !== document.body
      ? document.activeElement
      : null
  )

  const publishColdInput = useCallback(
    (nextQuery: string, input: HTMLInputElement | null): void => {
      const end = nextQuery.length
      setPendingCmdJLoadingInput({
        query: nextQuery,
        selectionStart: input?.selectionStart ?? end,
        selectionEnd: input?.selectionEnd ?? end,
        enteredBotScope: enteredBotScopeRef.current
      })
    },
    []
  )

  useEffect(() => {
    capturePendingCmdJPreviousFocus(preOpenFocus)
    const endLoadingSession = beginCmdJLoadingSession(seededQuery.length > 0)
    return () => {
      endLoadingSession()
      if (useAppStore.getState().activeModal !== 'worktree-palette') {
        clearPendingCmdJLoadingState()
      }
    }
  }, [preOpenFocus, seededQuery.length])

  // Attach on document in capture phase (matching useWorktreeJumpPaletteBotScope) because Radix mounts its portal input after initial effect.
  useEffect(() => {
    const fieldOf = (event: Event): HTMLInputElement | null => {
      const input = inputRef.current
      return input && event.target === input ? input : null
    }
    let composingFromEmpty = false
    const onBeforeInput = (event: InputEvent): void => {
      const input = fieldOf(event)
      if (
        input &&
        !event.isComposing &&
        !enteredBotScopeRef.current &&
        input.value === '' &&
        event.inputType === 'insertText' &&
        BOT_SCOPE_TRIGGERS.has(event.data ?? '')
      ) {
        enteredBotScopeRef.current = true
      }
    }
    const onCompositionStart = (event: CompositionEvent): void => {
      const input = fieldOf(event)
      composingFromEmpty = input !== null && input.value === '' && !enteredBotScopeRef.current
    }
    const onCompositionEnd = (event: CompositionEvent): void => {
      const input = fieldOf(event)
      if (input && composingFromEmpty && BOT_SCOPE_TRIGGERS.has(event.data)) {
        enteredBotScopeRef.current = true
        // Final input event often precedes compositionend; republish committed value, caret, and bot scope together.
        publishColdInput(input.value, input)
      } else if (input && input.value.length > 0) {
        publishColdInput(input.value, input)
      }
      composingFromEmpty = false
    }
    document.addEventListener('beforeinput', onBeforeInput, true)
    document.addEventListener('compositionstart', onCompositionStart, true)
    document.addEventListener('compositionend', onCompositionEnd, true)
    return () => {
      document.removeEventListener('beforeinput', onBeforeInput, true)
      document.removeEventListener('compositionstart', onCompositionStart, true)
      document.removeEventListener('compositionend', onCompositionEnd, true)
    }
  }, [publishColdInput])

  const placeholder = t('auto.components.WorktreeJumpPalette.4ee378034d', 'Jump to...')

  const imeProps = useImeTextFieldProps<HTMLInputElement>({
    onKeyDown: (event) => {
      if (!isImeCompositionKeyDown(event) && isEarlyPaletteGesture(event)) {
        enqueuePendingCmdJEarlyGesture({
          key: event.key,
          code: event.code,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey
        })
      }
    }
  })

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) {
          const restoreTarget = peekPendingCmdJPreviousFocus()
          clearPendingCmdJLoadingState()
          closeModal()
          if (restoreTarget?.isConnected) {
            requestAnimationFrame(() => restoreTarget.focus({ preventScroll: true }))
          }
        }
      }}
    >
      <DialogPrimitive.Portal container={portalContainer ?? undefined}>
        <DialogOverlay />
        <DialogPrimitive.Content
          data-slot="command-dialog-content"
          // Match CommandDialog's palette geometry and shadow so swapping in the resolved chunk does not jump.
          className="@container/palette fixed top-[min(10%,4rem)] left-[50%] z-50 w-[900px] max-w-[96vw] max-h-[min(90vh,calc(100vh-1.5rem))] translate-x-[-50%] overflow-hidden rounded-xl border border-floating-border/70 bg-dialog-surface text-foreground shadow-[0_26px_84px_rgba(0,0,0,0.32)] outline-none dark:shadow-[0_24px_72px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.06)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-100"
          onEscapeKeyDown={(event) => handleImeOverlayEscape(event)}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            const input = inputRef.current
            if (input) {
              input.focus({ preventScroll: true })
              const end = input.value.length
              input.setSelectionRange(end, end)
            }
          }}
          onCloseAutoFocus={(event) => {
            // Avoid bouncing focus back to the terminal when unmounting for the resolved palette.
            if (useAppStore.getState().activeModal === 'worktree-palette') {
              event.preventDefault()
            }
          }}
        >
          <DialogPrimitive.Title className="sr-only">{placeholder}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {placeholder}
          </DialogPrimitive.Description>
          <div className="mx-3 mt-3 flex items-center rounded-lg border border-border/55 bg-muted/28 px-3 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
            <Search className="mr-3 size-4 shrink-0 text-muted-foreground/60" />
            <input
              ref={inputRef}
              value={query}
              {...imeProps}
              onChange={(event) => {
                const next = event.target.value
                if (next === '' || (!next.startsWith('@') && !next.startsWith('＠'))) {
                  enteredBotScopeRef.current = false
                }
                setQuery(next)
                publishColdInput(next, event.currentTarget)
              }}
              onSelect={(event) => {
                if (event.currentTarget.value.length > 0 || enteredBotScopeRef.current) {
                  publishColdInput(event.currentTarget.value, event.currentTarget)
                }
              }}
              placeholder={placeholder}
              aria-label={placeholder}
              className="flex h-12 min-w-0 flex-1 rounded-md bg-transparent py-3 text-sm text-ellipsis outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div className="mt-2 h-6 shrink-0" aria-hidden="true" />
          <div
            aria-busy="true"
            className="h-[min(406px,600px,calc(100vh-14rem))] overflow-hidden px-2.5 pb-2.5 pt-2"
          >
            <WorktreeJumpPaletteLoadingSkeleton />
          </div>
          <div
            data-slot="palette-footer"
            className="flex items-center justify-end border-t border-border/60 py-2.5 pl-[25px] pr-[25px] text-[10px] text-muted-foreground/82"
          >
            <div className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
              <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
                <kbd className="rounded border border-border/60 bg-muted/50 px-1 py-0.5 font-mono text-[10px] leading-none">
                  {t('auto.components.WorktreeJumpPalette.f65d992a11', 'Enter')}
                </kbd>
                <span>{t('auto.components.WorktreeJumpPalette.45def60329', 'Open')}</span>
              </span>
              <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
                <kbd className="rounded border border-border/60 bg-muted/50 px-1 py-0.5 font-mono text-[10px] leading-none">
                  {t('auto.components.WorktreeJumpPalette.66b5a67bee', 'Esc')}
                </kbd>
                <span>{t('auto.components.WorktreeJumpPalette.75499e01d9', 'Close')}</span>
              </span>
              <span className="inline-flex items-center gap-[3px] whitespace-nowrap">
                <kbd className="rounded border border-border/60 bg-muted/50 px-1 py-0.5 font-mono text-[10px] leading-none">
                  ↑↓
                </kbd>
                <span>{t('auto.components.WorktreeJumpPalette.ac037cfac2', 'Move')}</span>
              </span>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
