import { useState } from 'react'
import {
  TAB_COLOR_PRESETS,
  normalizeTabColor,
  parseTabColorInput,
  resolveTabColorPresentation
} from '#shared/workspace-layout/tab-color'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { cn } from '@/lib/class-names'

const PARTIAL_HEX_DRAFT_PATTERN = /^#?[0-9a-fA-F]{0,6}$/
const FALLBACK_PICKER_HEX = TAB_COLOR_PRESETS[0]

type DraftState = {
  synced: string
  value: string
  dirty: boolean
  submittedInvalid: boolean
}

export function TabCustomColorInput({
  color,
  onApply,
  onDraftValidColorChange,
  inMenu = false,
  disabled = false,
  className
}: {
  color: string | null | undefined
  onApply: (hex: string) => void
  onDraftValidColorChange?: (hex: string | null) => void
  inMenu?: boolean
  disabled?: boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const syncedColor = normalizeTabColor(color) ?? ''
  const [draftState, setDraftState] = useState<DraftState>(() => ({
    synced: syncedColor,
    value: syncedColor,
    dirty: false,
    submittedInvalid: false
  }))

  const rawDraft =
    draftState.dirty || draftState.synced === syncedColor ? draftState.value : syncedColor
  const parsedDraft = parseTabColorInput(rawDraft)
  const trimmedDraft = rawDraft.trim()
  const hasInvalidChars =
    draftState.dirty && trimmedDraft.length > 0 && !PARTIAL_HEX_DRAFT_PATTERN.test(trimmedDraft)
  const showInvalid = hasInvalidChars || (draftState.submittedInvalid && parsedDraft === null)

  const pickerHex = parsedDraft ?? (syncedColor || FALLBACK_PICKER_HEX)
  const pickerPresentation = resolveTabColorPresentation(pickerHex)

  const handleSubmit = (): void => {
    if (disabled) {
      return
    }
    if (parsedDraft === null) {
      setDraftState({
        synced: syncedColor,
        value: rawDraft,
        dirty: true,
        submittedInvalid: trimmedDraft.length > 0
      })
      return
    }
    setDraftState({
      synced: syncedColor,
      value: parsedDraft,
      dirty: false,
      submittedInvalid: false
    })
    onDraftValidColorChange?.(parsedDraft)
    onApply(parsedDraft)
  }

  const stopMenuEvent = (event: React.SyntheticEvent): void => {
    if (inMenu) {
      event.stopPropagation()
    }
  }

  return (
    <div
      data-tab-color-custom=""
      className={cn('min-w-0', className)}
      onPointerDown={stopMenuEvent}
      onMouseDown={stopMenuEvent}
      onClick={stopMenuEvent}
    >
      <div className="flex items-center gap-1.5">
        <label
          className={cn(
            'relative flex size-7 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-input shadow-xs focus-within:ring-2 focus-within:ring-ring/50',
            disabled && 'pointer-events-none opacity-50'
          )}
          style={pickerPresentation?.dotStyle}
        >
          <input
            type="color"
            value={pickerHex}
            disabled={disabled}
            aria-label={t(
              'components.tab.bar.SortableTabContextMenu.customColorPicker',
              'Pick custom color'
            )}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
            onChange={(event) => {
              const normalized = normalizeTabColor(event.target.value)
              if (!normalized) {
                return
              }
              setDraftState({
                synced: syncedColor,
                value: normalized,
                dirty: false,
                submittedInvalid: false
              })
              onDraftValidColorChange?.(normalized)
              onApply(normalized)
            }}
            onKeyDown={(event) => {
              if (inMenu && event.key !== 'Escape') {
                event.stopPropagation()
              }
            }}
          />
        </label>
        <Input
          variant="code"
          density="compact"
          value={rawDraft}
          disabled={disabled}
          placeholder={pickerHex}
          spellCheck={false}
          autoComplete="off"
          aria-label={t(
            'components.tab.bar.SortableTabContextMenu.customHexInput',
            'Custom hex color'
          )}
          aria-invalid={showInvalid}
          className="min-w-0 flex-1"
          onChange={(event) => {
            const nextValue = event.target.value
            setDraftState({
              synced: syncedColor,
              value: nextValue,
              dirty: true,
              submittedInvalid: false
            })
            onDraftValidColorChange?.(parseTabColorInput(nextValue))
          }}
          onBlur={() => {
            if (draftState.dirty && trimmedDraft.length > 0 && parsedDraft === null) {
              setDraftState((current) => ({ ...current, submittedInvalid: true }))
            }
          }}
          onKeyDown={(event) => {
            if (inMenu && event.key !== 'Escape') {
              event.stopPropagation()
            }
            if (event.key === 'Enter' && !isImeCompositionKeyDown(event)) {
              event.preventDefault()
              event.stopPropagation()
              handleSubmit()
            }
          }}
        />
        <Button
          type="button"
          variant="secondary"
          size="toolbar"
          disabled={disabled || trimmedDraft.length === 0}
          className="shrink-0"
          onClick={handleSubmit}
        >
          {t('components.tab.bar.SortableTabContextMenu.applyCustomColor', 'Apply')}
        </Button>
      </div>
      {showInvalid ? (
        <p role="alert" className="mt-1 text-2xs leading-3.5 text-destructive">
          {t(
            'components.tab.bar.SortableTabContextMenu.invalidHexColor',
            'Use a hex color like #3b82f6'
          )}
        </p>
      ) : null}
    </div>
  )
}
