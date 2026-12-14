import { useId, useRef, useState } from 'react'
import {
  DEFAULT_NATIVE_CHAT_WIDE_WIDTH,
  MAX_NATIVE_CHAT_WIDE_WIDTH,
  MIN_NATIVE_CHAT_WIDE_WIDTH,
  type NativeChatAppearanceSettings
} from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '../../../ui/input'
import { Slider } from '../../../ui/slider'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsDisabledControlTooltip } from '../../form-controls/SettingsDisabledControlTooltip'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { chatWideWidthDisabledHint, chatWideWidthDisabledTooltip } from './chat-appearance-search'

type AppearanceChatWideWidthControlProps = {
  appearance: Required<NativeChatAppearanceSettings>
  entry: SettingsSearchEntry
  shortcuts: { widen: string | null; narrow: string | null }
  onChange: (updates: NativeChatAppearanceSettings) => void
  forceVisible?: boolean
}

const SLIDER_STEP = 16

export function AppearanceChatWideWidthControl({
  appearance,
  entry,
  shortcuts,
  onChange,
  forceVisible
}: AppearanceChatWideWidthControlProps): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const isPointerDraggingRef = useRef(false)
  const [sliderDraft, setSliderDraft] = useState<number | null>(null)
  const [inputDraft, setInputDraft] = useState<string | null>(null)
  const disabled = appearance.width !== 'wide'
  const currentSliderValue = disabled ? appearance.wideWidth : (sliderDraft ?? appearance.wideWidth)
  const displayInputValue = inputDraft ?? String(currentSliderValue)
  const pxLabel = t('settings.appearance.chat.pixels', 'px')

  const endSliderDrag = (): void => {
    isPointerDraggingRef.current = false
    setSliderDraft(null)
  }

  const commitInput = (): void => {
    if (disabled || inputDraft === null) {
      return
    }
    const trimmed = inputDraft.trim()
    setInputDraft(null)
    endSliderDrag()
    if (trimmed === '') {
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      return
    }
    const clamped = Math.min(
      MAX_NATIVE_CHAT_WIDE_WIDTH,
      Math.max(MIN_NATIVE_CHAT_WIDE_WIDTH, Math.round(parsed))
    )
    if (clamped !== appearance.wideWidth) {
      onChange({ wideWidth: clamped })
    }
  }

  return (
    <SearchableSetting id={entry.targetSectionId} {...entry} forceVisible={forceVisible}>
      <SettingsRow
        label={entry.title}
        htmlFor={inputId}
        description={
          disabled ? (
            chatWideWidthDisabledHint(shortcuts, t)
          ) : (
            <>
              {entry.description}
              <span className="ml-1 text-muted-foreground/70">
                {t('auto.components.settings.SettingsFormControls.b661b034ec', '· Default:')}{' '}
                {DEFAULT_NATIVE_CHAT_WIDE_WIDTH}
              </span>
            </>
          )
        }
        control={
          <SettingsDisabledControlTooltip
            reason={disabled ? chatWideWidthDisabledTooltip(t) : undefined}
          >
            <span className="inline-flex max-w-full flex-wrap items-center gap-2">
              <span className="inline-block w-32 sm:w-40">
                <Slider
                  disabled={disabled}
                  min={MIN_NATIVE_CHAT_WIDE_WIDTH}
                  max={MAX_NATIVE_CHAT_WIDE_WIDTH}
                  step={SLIDER_STEP}
                  value={[currentSliderValue]}
                  thumbLabels={[entry.title]}
                  thumbValueLabels={[`${currentSliderValue} ${pxLabel}`]}
                  onPointerDown={() => {
                    if (!disabled) {
                      isPointerDraggingRef.current = true
                    }
                  }}
                  onPointerUp={endSliderDrag}
                  onPointerCancel={endSliderDrag}
                  onLostPointerCapture={endSliderDrag}
                  onValueChange={([value]) => {
                    setInputDraft(null)
                    if (isPointerDraggingRef.current) {
                      setSliderDraft(value)
                    } else {
                      setSliderDraft(null)
                    }
                  }}
                  onValueCommit={([value]) => {
                    endSliderDrag()
                    if (value !== appearance.wideWidth) {
                      onChange({ wideWidth: value })
                    }
                  }}
                />
              </span>
              <Input
                id={inputId}
                type="number"
                variant="numeric"
                disabled={disabled}
                min={MIN_NATIVE_CHAT_WIDE_WIDTH}
                max={MAX_NATIVE_CHAT_WIDE_WIDTH}
                step={1}
                aria-label={entry.title}
                value={displayInputValue}
                onChange={(e) => setInputDraft(e.target.value)}
                onBlur={commitInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitInput()
                  } else if (e.key === 'Escape') {
                    setInputDraft(null)
                    endSliderDrag()
                  }
                }}
                className="w-20"
              />
              <span className="shrink-0 text-xs text-muted-foreground">{pxLabel}</span>
            </span>
          </SettingsDisabledControlTooltip>
        }
      />
    </SearchableSetting>
  )
}
