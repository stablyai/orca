import { useSyncExternalStore } from 'react'
import {
  getProviderRuntimeSessionGeneration,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { nativeChatShowsTurnDiffSummary } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  buildPrWatchSettingsPatch,
  DEFAULT_PR_WATCH_EVENTS,
  prWatchModeOf,
  shouldShowPrWatchUpgradeTip,
  type PrWatchEventToggleKey,
  type PrWatchMode,
  type PrWatchSettings,
  type PrWatchSettingsPatch
} from '../../../../../shared/settings/pr-watch-settings'
import { useAppStore } from '../../../store/index'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { SettingsGroup, SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch, type SettingsSearchEntry } from '../search/settings-search'
import {
  getChatTurnActivityEntriesByKey,
  getChatTurnActivityTitle
} from './chat-turn-activity-search'
import { useTranslate } from '../../../i18n/use-translate'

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

type PrWatchQueueEntry = { count: number; draft?: PrWatchSettings; chain: Promise<void> }
const prWatchQueues = new Map<number, PrWatchQueueEntry>()
const prWatchListeners = new Set<() => void>()
const notifyPrWatchQueue = (): void => prWatchListeners.forEach((fn) => fn())
const subscribePrWatchQueue = (fn: () => void): (() => void) => {
  prWatchListeners.add(fn)
  return () => prWatchListeners.delete(fn)
}

/** Chains PR-watch updates per runtime session generation across Settings and Chat remounts. */
export function queuePrWatchUpdate(
  current: PrWatchSettings | undefined,
  patch: PrWatchSettingsPatch,
  persist: (next: ReturnType<typeof buildPrWatchSettingsPatch>) => void | Promise<void>
): PrWatchSettings {
  const key = getProviderRuntimeSessionGeneration()
  const q = prWatchQueues.get(key) ?? { count: 0, chain: Promise.resolve() }
  const next = buildPrWatchSettingsPatch(q.count > 0 ? q.draft : current, patch)
  q.count += 1
  q.draft = next.prWatch
  prWatchQueues.set(key, q)
  notifyPrWatchQueue()
  q.chain = q.chain
    .catch(() => undefined)
    .then(() => persist(next))
    .finally(() => {
      if ((q.count -= 1) <= 0) {
        prWatchQueues.delete(key)
        notifyPrWatchQueue()
      }
    })
  return next.prWatch
}

/** 3-mode PR & CI updates setting (Wake agent / Show only / Off) with nested per-event switches. */
function ChatPrWatchSetting({
  settings,
  updateSettings,
  entry,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  entry: SettingsSearchEntry
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const generation = useProviderRuntimeSessionGeneration()
  const optimistic = useSyncExternalStore(
    subscribePrWatchQueue,
    () => prWatchQueues.get(generation)?.draft
  )
  const effective = optimistic ?? settings.prWatch
  const mode = prWatchModeOf({ prWatch: effective })
  const events = effective?.events ?? DEFAULT_PR_WATCH_EVENTS
  const save = (patch: PrWatchSettingsPatch): void => {
    queuePrWatchUpdate(settings.prWatch, patch, updateSettings)
  }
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
  const renderEventRow = (
    key: Exclude<PrWatchEventToggleKey, 'mergedOrClosed'>,
    label: string,
    description: string
  ): React.JSX.Element => (
    <SettingsSwitchRow
      label={label}
      description={description}
      checked={events[key]}
      ariaLabel={label}
      onChange={() => save({ events: { [key]: !events[key] } })}
    />
  )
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
      {shouldShowPrWatchUpgradeTip({ prWatch: effective }) ? (
        <PrWatchUpgradeTip
          className="mb-3"
          onTurnOff={() => save({ mode: 'off', upgradeTipDismissed: true })}
          onDismiss={() => save({ upgradeTipDismissed: true })}
        />
      ) : null}
      {mode === 'wake' ? (
        <SettingsGroupNestedRows>
          {renderEventRow(
            'ciFailed',
            t('settings.prWatch.ciFailed', 'CI failures'),
            t('settings.prWatch.ciFailedDesc', 'Wake when checks fail on a pull request.')
          )}
          {renderEventRow(
            'ciPassed',
            t('settings.prWatch.ciPassed', 'CI passing'),
            t('settings.prWatch.ciPassedDesc', 'Wake once when all checks finish passing.')
          )}
          {renderEventRow(
            'humanComments',
            t('settings.prWatch.human', 'Human reviews & comments'),
            t('settings.prWatch.humanDesc', 'Wake on teammate reviews and comments.')
          )}
          {renderEventRow(
            'conflicts',
            t('settings.prWatch.conflicts', 'Merge conflicts'),
            t(
              'settings.prWatch.conflictsDesc',
              'Wake when a pull request conflicts with its base branch.'
            )
          )}
          {renderEventRow(
            'reviewBotComments',
            t('settings.prWatch.bots', 'Automated review bots'),
            t('settings.prWatch.botsDesc', 'Wake on comments and reviews from GitHub bot accounts.')
          )}
        </SettingsGroupNestedRows>
      ) : null}
    </SearchableSetting>
  )
}

/** What a turn did, shown under its reply: each switch also has a Hide on its card. */
export function ChatTurnActivitySetting({
  settings,
  updateSettings,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStore((state) => state.settingsSearchQuery)
  const entries = getChatTurnActivityEntriesByKey()
  if (!forceVisible && !matchesSettingsSearch(query, Object.values(entries))) {
    return null
  }
  const turnDiffsShown = nativeChatShowsTurnDiffSummary(settings)
  const openedPullRequestsShown = settings.nativeChatOpenedPullRequests !== false
  return (
    <SettingsGroup id="chat-turn-activity" title={getChatTurnActivityTitle(t)}>
      <SearchableSetting
        {...entries.turnDiffs}
        id={entries.turnDiffs.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.turnDiffs.title}
          description={entries.turnDiffs.description}
          checked={turnDiffsShown}
          ariaLabel={entries.turnDiffs.title}
          onChange={() => updateSettings({ nativeChatTurnDiffSummary: !turnDiffsShown })}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.openedPullRequests}
        id={entries.openedPullRequests.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.openedPullRequests.title}
          description={entries.openedPullRequests.description}
          checked={openedPullRequestsShown}
          ariaLabel={entries.openedPullRequests.title}
          onChange={() =>
            updateSettings({ nativeChatOpenedPullRequests: !openedPullRequestsShown })
          }
        />
      </SearchableSetting>
      <ChatPrWatchSetting
        settings={settings}
        updateSettings={updateSettings}
        entry={entries.ciResultLines}
        forceVisible={forceVisible}
      />
    </SettingsGroup>
  )
}
