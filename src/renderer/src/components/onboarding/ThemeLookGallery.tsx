import type React from 'react'
import { useMemo, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { usePluginTerminalThemes, usePluginThemes } from '@/store/plugins/appearance/plugin-themes'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { buildThemeLooks, type ThemeLook, type ThemeLookBase } from './onboarding-theme-looks'
import { selectedThemeLookId } from './onboarding-theme-look-settings'

export type ThemeLooksByBase = Record<ThemeLookBase, ThemeLook[]>

/** The looks for both modes and which one each mode's slot holds now. */
export function useThemeLooks(
  settings: GlobalSettings | null,
  baseline: GlobalSettings | null
): {
  looks: ThemeLooksByBase
  selected: Record<ThemeLookBase, string | null>
  pluginTerminalThemes: ReturnType<typeof usePluginTerminalThemes>
} {
  const t = useTranslate()
  const pluginThemes = usePluginThemes()
  const pluginTerminalThemes = usePluginTerminalThemes()
  const languageRevision = useUiLanguageRevision()
  const looks = useMemo<ThemeLooksByBase>(() => {
    if (!baseline) {
      return { dark: [], light: [] }
    }
    const labels = {
      orca: t('components.onboarding.theme.looks.sourceBuiltIn', 'Built in'),
      community: t('components.onboarding.theme.looks.sourceCommunity', 'Terminal palette'),
      builtIn: (base: ThemeLookBase) =>
        base === 'dark'
          ? t('components.onboarding.theme.looks.orcaDark', 'Quibo Dark')
          : t('components.onboarding.theme.looks.orcaLight', 'Quibo Light')
    }
    const build = (base: ThemeLookBase): ThemeLook[] =>
      buildThemeLooks({ base, pluginThemes, pluginTerminalThemes, baseline, labels }, t)
    return { dark: build('dark'), light: build('light') }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- languageRevision re-reads translated labels
  }, [baseline, pluginThemes, pluginTerminalThemes, languageRevision, t])
  const selected = {
    dark: settings ? selectedThemeLookId(settings, 'dark', looks.dark) : null,
    light: settings ? selectedThemeLookId(settings, 'light', looks.light) : null
  }
  return { looks, selected, pluginTerminalThemes }
}

/** Under System: quiet borderless switch for which persisted look the strip edits. */
export function ThemeSlotControl({
  value,
  osBase,
  onChange
}: {
  value: ThemeLookBase
  osBase: ThemeLookBase
  onChange: (base: ThemeLookBase) => void
}): React.JSX.Element {
  const t = useTranslate()
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])
  const options: { value: ThemeLookBase; label: string; tooltip: string }[] = [
    {
      value: 'dark',
      label: t('components.onboarding.theme.looks.darkLook', 'Dark look'),
      tooltip: t(
        'components.onboarding.theme.looks.showsWhenDark',
        'Shows when your system is dark'
      )
    },
    {
      value: 'light',
      label: t('components.onboarding.theme.looks.lightLook', 'Light look'),
      tooltip: t(
        'components.onboarding.theme.looks.showsWhenLight',
        'Shows when your system is light'
      )
    }
  ]

  const selectIndex = (next: number): void => {
    onChange(options[next].value)
    buttonRefs.current[next]?.focus()
  }

  return (
    <div
      role="radiogroup"
      aria-label={t('components.onboarding.theme.looks.slotLabel', 'Look to edit')}
      className="inline-flex items-center gap-1"
    >
      {options.map((opt, index) => {
        const active = opt.value === value
        return (
          <Tooltip key={opt.value}>
            <TooltipTrigger asChild>
              <button
                ref={(el) => {
                  buttonRefs.current[index] = el
                }}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                onClick={() => onChange(opt.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'ArrowRight' ||
                    event.key === 'ArrowLeft' ||
                    event.key === 'ArrowUp' ||
                    event.key === 'ArrowDown'
                  ) {
                    event.preventDefault()
                    selectIndex((index + 1) % options.length)
                  } else if (event.key === 'Home') {
                    event.preventDefault()
                    selectIndex(0)
                  } else if (event.key === 'End') {
                    event.preventDefault()
                    selectIndex(options.length - 1)
                  }
                }}
                className={cn(
                  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                  active
                    ? 'bg-accent/70 font-medium text-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {opt.label}
                {opt.value === osBase && (
                  <>
                    {' '}
                    <span className="text-2xs font-normal text-muted-foreground">
                      {t('components.onboarding.theme.looks.activeNow', 'now')}
                    </span>
                  </>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4} style={{ zIndex: 110 }}>
              {opt.tooltip}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
