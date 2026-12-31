import { useContext } from 'react'
import { Palette } from 'lucide-react'
import type { Bot } from '#shared/bot-types'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { normalizeTabColor, resolveTabColorPresentation } from '#shared/workspace-layout/tab-color'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getTabColorLabel,
  getTabColorPresetEntries
} from '../../tab-bar/terminal-tabs/tab-color-presets'
import { TabCustomColorInput } from '../../tab-bar/terminal-tabs/TabCustomColorInput'
import { SettingsControlsOffContext } from './BotSettingsRows'

export function BotTabColorRow({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const currentColor = normalizeTabColor(bot.tabColor)
  const presets = getTabColorPresetEntries(t)
  const isCustomColor =
    currentColor !== null && !presets.some((preset) => preset.value === currentColor)
  const customPresentation = isCustomColor ? resolveTabColorPresentation(currentColor) : null
  const activePresentation = resolveTabColorPresentation(currentColor)
  const currentLabel =
    getTabColorLabel(currentColor, t) ??
    t('auto.components.tab.bar.SortableTabContextMenu.20baa43c05', 'None')

  const handleSelect = (next: string | null): void => {
    if (next === currentColor) {
      return
    }
    void update({ tabColor: next })
  }

  return (
    <div
      data-inset-row=""
      data-row-icon=""
      className="flex min-w-0 flex-col gap-2 py-2.5 pr-2.5 pl-3 text-[13px]"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex w-4 shrink-0 justify-center text-muted-foreground [&_svg]:size-4 in-data-bot-settings-root:[&_svg]:size-3.5">
          <Palette />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium leading-[18px]">
            {t('bots.settingsView.tabColor', 'Tab color')}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {activePresentation ? (
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full"
              style={activePresentation.dotStyle}
            />
          ) : null}
          <span className={cn(isCustomColor && 'font-mono')}>{currentLabel}</span>
          {currentColor !== null ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs-compact"
              disabled={controlsOff}
              onClick={() => handleSelect(null)}
            >
              {t('bots.settingsView.tabColorClear', 'Clear')}
            </Button>
          ) : null}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-2 pl-6.5">
        <p className="text-xs leading-4 text-muted-foreground">
          {t(
            'bots.settingsView.tabColorDetail',
            'Inherited by all chats of this bot unless a tab sets its own color.'
          )}
        </p>
        <fieldset disabled={controlsOff} className="flex min-w-0 flex-col gap-2">
          <div
            role="group"
            aria-label={t('bots.settingsView.tabColor', 'Tab color')}
            className="flex flex-wrap items-center gap-2"
          >
            {presets.map((preset) => {
              const isSelected = currentColor === preset.value
              return (
                <button
                  key={preset.value ?? 'none'}
                  type="button"
                  aria-label={preset.label}
                  aria-pressed={isSelected}
                  style={preset.value ? { backgroundColor: preset.value } : undefined}
                  onClick={() => handleSelect(preset.value)}
                  className={cn(
                    'relative flex size-4 cursor-pointer items-center justify-center rounded-full border outline-none transition-transform duration-150 hover:scale-110 focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none',
                    preset.value === null
                      ? 'border-muted-foreground/50 bg-transparent'
                      : 'border-transparent',
                    isSelected && 'ring-2 ring-foreground ring-offset-2 ring-offset-background'
                  )}
                >
                  {preset.value === null ? (
                    <span className="block h-px w-3 rotate-45 bg-muted-foreground/80" />
                  ) : null}
                </button>
              )
            })}
            {customPresentation ? (
              <span
                aria-hidden
                style={customPresentation.dotStyle}
                className="size-4 rounded-full ring-2 ring-foreground ring-offset-2 ring-offset-background"
              />
            ) : null}
          </div>
          <TabCustomColorInput
            color={currentColor}
            disabled={controlsOff}
            onApply={(hex) => handleSelect(hex)}
            className="max-w-56"
          />
        </fieldset>
      </div>
    </div>
  )
}
