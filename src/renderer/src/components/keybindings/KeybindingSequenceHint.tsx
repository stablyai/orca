import React, { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '@/i18n/use-translate'
import {
  cancelPendingKeybindingSequence,
  getPendingKeybindingSequenceContext,
  runSequenceAction,
  usePendingKeybindingSequence
} from '@/lib/keyboard/keybinding-sequence-state'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'

const MAX_VISIBLE_HINTS = 16

/** Which-key style popup showing valid next keys while a multi-key shortcut sequence is pending. */
export function KeybindingSequenceHint(): React.JSX.Element | null {
  const pending = usePendingKeybindingSequence()
  const t = useTranslate()

  useEffect(() => {
    if (!pending) {
      return
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (
        event.target instanceof Element &&
        event.target.closest('[data-keybinding-sequence-hint]') !== null
      ) {
        return
      }
      cancelPendingKeybindingSequence()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => window.removeEventListener('pointerdown', onPointerDown, true)
  }, [pending])

  if (!pending) {
    return null
  }

  const visibleHints = pending.hints.slice(0, MAX_VISIBLE_HINTS)
  const hiddenCount = pending.hints.length - visibleHints.length

  return createPortal(
    <div
      data-keybinding-sequence-hint=""
      role="status"
      aria-live="polite"
      className="fixed bottom-4 left-1/2 z-50 w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-floating"
    >
      <div className="mb-2 flex items-center justify-between gap-3 border-b border-border/70 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <ShortcutKeyCombo
            keys={pending.formattedPrefix[0] ?? []}
            chords={pending.formattedPrefix}
            size="compact"
          />
          <span className="text-xs text-muted-foreground">
            {t('keybindings.sequence.waitingNextKey', 'Waiting for next key…')}
          </span>
        </div>
        <span className="shrink-0 text-2xs text-muted-foreground">
          {t('keybindings.sequence.escCancel', 'Esc to cancel')}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
        {visibleHints.map((hint) =>
          hint.kind === 'action' ? (
            <button
              key={`${hint.chord}-${hint.actionId}`}
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const actionContext = getPendingKeybindingSequenceContext()
                cancelPendingKeybindingSequence()
                runSequenceAction(hint.actionId, actionContext)
              }}
              className="flex min-w-0 items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate text-foreground">{hint.title}</span>
              <ShortcutKeyCombo keys={hint.formattedChord} size="compact" className="shrink-0" />
            </button>
          ) : (
            <div
              key={`prefix-${hint.chord}`}
              className="flex min-w-0 items-center justify-between gap-2 rounded-md px-2 py-1 text-xs"
            >
              <span className="truncate text-muted-foreground">
                {t('keybindings.sequence.prefixGroup', '+{{count}} shortcuts ({{preview}})', {
                  count: hint.count,
                  preview: hint.sampleTitles.join(', ')
                })}
              </span>
              <ShortcutKeyCombo keys={hint.formattedChord} size="compact" className="shrink-0" />
            </div>
          )
        )}
      </div>

      {hiddenCount > 0 || pending.canPassthroughPrefix ? (
        <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/70 pt-1.5 text-2xs text-muted-foreground">
          <span>
            {pending.canPassthroughPrefix
              ? t(
                  'keybindings.sequence.terminalPassthrough',
                  'Press the prefix again to send it to the terminal.'
                )
              : null}
          </span>
          {hiddenCount > 0 ? (
            <span className="shrink-0">
              {t('keybindings.sequence.moreCount', '+{{count}} more', {
                count: hiddenCount
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>,
    document.body
  )
}
