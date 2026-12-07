import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  buildPrWatchSettingsPatch,
  DEFAULT_PR_WATCH_EVENTS,
  prWatchModeOf,
  shouldShowPrWatchUpgradeTip,
  type PrWatchEventToggleKey,
  type PrWatchMode
} from '../../../../../shared/settings/pr-watch-settings'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import type { SettingsSearchEntry } from '../search/settings-search'

/** One-time dismissible tip for users who previously hid passive CI lines before waking became default ON. */
export function PrWatchUpgradeTip({
  onTurnOff,
  onDismiss,
  className
}: {
  onTurnOff: () => void
  onDismiss: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 font-sans text-xs text-muted-foreground',
        className
      )}
    >
      <span className="flex min-w-0 items-start gap-2">
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>
          {t(
            'settings.prWatch.tip',
            'PR & CI updates now wake the owning agent when checks fail, finish, or reviews arrive.'
          )}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1.5">
        <Button type="button" variant="secondary" size="xs" onClick={onTurnOff}>
          {t('settings.prWatch.tipOff', 'Turn off')}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onDismiss}>
          {t('settings.prWatch.tipOk', 'Got it')}
        </Button>
      </span>
    </div>
  )
}

/** 3-mode PR & CI updates setting (Wake agent / Show only / Off) with nested per-event switches. */
export function ChatPrWatchSetting({
  settings,
  updateSettings,
  entry,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  entry: SettingsSearchEntry
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const mode = prWatchModeOf(settings)
  const events = settings.prWatch?.events ?? DEFAULT_PR_WATCH_EVENTS
  const save = (patch: Parameters<typeof buildPrWatchSettingsPatch>[1]): void =>
    updateSettings(buildPrWatchSettingsPatch(settings.prWatch, patch))
  const desc =
    mode === 'wake'
      ? t(
          'settings.prWatch.wakeDesc',
          'Shows CI result lines in chat and wakes the owning agent on PR updates, with built-in loop caps.'
        )
      : mode === 'show'
        ? t(
            'settings.prWatch.showDesc',
            'Shows passive CI result lines in chat without waking agents.'
          )
        : t('settings.prWatch.offDesc', 'Hides CI result lines and stops automatic PR wakes.')
  const rows: readonly [Exclude<PrWatchEventToggleKey, 'mergedOrClosed'>, string, string][] = [
    [
      'ciFailed',
      t('settings.prWatch.ciFailed', 'CI failures'),
      t('settings.prWatch.ciFailedDesc', 'Wake when checks fail on a pull request.')
    ],
    [
      'ciPassed',
      t('settings.prWatch.ciPassed', 'CI passing'),
      t('settings.prWatch.ciPassedDesc', 'Wake once when all checks finish passing.')
    ],
    [
      'humanComments',
      t('settings.prWatch.human', 'Human reviews & comments'),
      t('settings.prWatch.humanDesc', 'Wake on teammate reviews and comments.')
    ],
    [
      'conflicts',
      t('settings.prWatch.conflicts', 'Merge conflicts'),
      t(
        'settings.prWatch.conflictsDesc',
        'Wake when a pull request conflicts with its base branch.'
      )
    ],
    [
      'reviewBotComments',
      t('settings.prWatch.bots', 'Automated review bots'),
      t('settings.prWatch.botsDesc', 'Wake on comments and reviews from GitHub bot accounts.')
    ]
  ]
  return (
    <SearchableSetting
      {...entry}
      id={entry.targetSectionId}
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <SettingsRow
        label={entry.title}
        description={desc}
        control={
          <SettingsSegmentedControl<PrWatchMode>
            size="sm"
            value={mode}
            ariaLabel={entry.title}
            options={[
              { value: 'wake', label: t('settings.prWatch.wake', 'Wake agent') },
              { value: 'show', label: t('settings.prWatch.show', 'Show only') },
              { value: 'off', label: t('settings.prWatch.off', 'Off') }
            ]}
            onChange={(nextMode) => save({ mode: nextMode })}
          />
        }
      />
      {shouldShowPrWatchUpgradeTip(settings) ? (
        <PrWatchUpgradeTip
          className="mb-3"
          onTurnOff={() => save({ mode: 'off', upgradeTipDismissed: true })}
          onDismiss={() => save({ upgradeTipDismissed: true })}
        />
      ) : null}
      {mode === 'wake' ? (
        <SettingsGroupNestedRows>
          {rows.map(([key, label, description]) => (
            <SettingsSwitchRow
              key={key}
              label={label}
              description={description}
              checked={events[key]}
              ariaLabel={label}
              onChange={() => save({ events: { [key]: !events[key] } })}
            />
          ))}
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}
