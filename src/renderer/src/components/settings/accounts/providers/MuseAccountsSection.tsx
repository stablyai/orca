import { useRef, useState } from 'react'
import { Loader2, RefreshCw, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  DEFAULT_MUSE_QUOTA_PROBE_SETTINGS,
  MAX_MUSE_PROBE_COOLDOWN_MINUTES,
  MAX_MUSE_PROBE_INACTIVITY_MINUTES,
  MAX_MUSE_PROBE_INTERVAL_MINUTES,
  MAX_MUSE_PROBE_MAX_RETRIES,
  MIN_MUSE_PROBE_COOLDOWN_MINUTES,
  MIN_MUSE_PROBE_INACTIVITY_MINUTES,
  MIN_MUSE_PROBE_INTERVAL_MINUTES,
  MIN_MUSE_PROBE_MAX_RETRIES,
  normalizeMuseQuotaProbeSettings,
  type MuseQuotaProbeSettings
} from '../../../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import { clampUsedPercent } from '../../../../../../shared/agent-usage/display/usage-percentage-display'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting
} from '../../../../../../shared/settings/host-owned-settings'
import { useAppStore } from '../../../../store/index'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup, SettingsGroupNestedRows } from '../../section-layout/SettingsGroup'
import { ACCOUNTS_MUSE_SECTION_ID } from '../accounts-muse-search'
import { formatTimeAgo } from '../../../status-bar/usage/provider-usage-time-format'
import { useResetCountdownClock } from '../../../status-bar/usage/useResetCountdownClock'
import { recomputeOn } from '@/lib/recompute-on'
import { NumericProbeInput } from './MuseProbeNumericInput'
import { executeMuseRefresh } from './muse-accounts-refresh'

const SEARCH_KEYWORDS = ['muse', 'quota', 'probe', 'usage', 'rate limit', 'inactivity', 'cooldown']

const readRemoteProbeSetting = (
  settings: HostSettingsReply
): { value: MuseQuotaProbeSettings; writable: boolean } | undefined => {
  const value = readHostOwnedSetting(settings, 'museQuotaProbe')
  return value
    ? {
        value: normalizeMuseQuotaProbeSettings(value),
        writable: hostAcceptsSettingWrite(settings, 'museQuotaProbe')
      }
    : undefined
}

type NumericField = Exclude<keyof MuseQuotaProbeSettings, 'enabled'>

export function MuseAccountsSection({
  settings,
  updateSettingsOrThrow,
  scopeEnvironmentId,
  museRateLimits: museRateLimitsProp,
  onRemoteRefreshed
}: {
  settings: GlobalSettings
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<void> | void
  scopeEnvironmentId: string | null
  museRateLimits?: ProviderRateLimits | null
  onRemoteRefreshed?: (rateLimits: RateLimitState | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const storeMuseRateLimits = useAppStore((s) => s.rateLimits.muse)
  const museRateLimits = museRateLimitsProp === undefined ? storeMuseRateLimits : museRateLimitsProp
  const refreshMuseRateLimits = useAppStore((s) => s.refreshMuseRateLimits)
  const [refreshMode, setRefreshMode] = useState<'passive' | 'probe' | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const saveFailedMessage = t(
    'auto.components.settings.MuseAccountsSection.saveFailed',
    'Could not save Muse quota probe settings'
  )
  const { setting: remoteSetting, update: updateRemote } = useServerSettingValue({
    environmentId: scopeEnvironmentId,
    read: readRemoteProbeSetting,
    updateFailedMessage: saveFailedMessage
  })

  const remoteReady = scopeEnvironmentId !== null && remoteSetting.state === 'ready'
  const canEdit = scopeEnvironmentId === null || (remoteReady && remoteSetting.value.writable)
  const policy: MuseQuotaProbeSettings =
    scopeEnvironmentId !== null
      ? remoteReady
        ? remoteSetting.value.value
        : DEFAULT_MUSE_QUOTA_PROBE_SETTINGS
      : normalizeMuseQuotaProbeSettings(settings.museQuotaProbe)

  const savePolicy = async (patch: Partial<MuseQuotaProbeSettings>): Promise<boolean> => {
    if (savingRef.current || !canEdit) {
      return false
    }
    savingRef.current = true
    setSaving(true)
    const next = normalizeMuseQuotaProbeSettings({ ...policy, ...patch })
    try {
      if (scopeEnvironmentId) {
        let failed = false
        await updateRemote({ museQuotaProbe: next }, { value: next, writable: true }, () => {
          failed = true
        })
        return !failed
      }
      await updateSettingsOrThrow({ museQuotaProbe: next })
      return true
    } catch (error) {
      toast.error(saveFailedMessage, { description: errorMessage(error) })
      return false
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const runRefresh = (allowProbe: boolean): void => {
    setRefreshMode(allowProbe ? 'probe' : 'passive')
    void executeMuseRefresh({
      scopeEnvironmentId,
      allowProbe,
      refreshMuseRateLimits,
      onRemoteRefreshed,
      onError: (error) => {
        toast.error(
          t('auto.components.settings.MuseAccountsSection.refreshFailed', 'Muse refresh failed'),
          { description: errorMessage(error) }
        )
      },
      onDone: () => setRefreshMode(null)
    })
  }

  const probeMode = museRateLimits?.usageMetadata?.probeMode
  const observedAtMs = museRateLimits?.usageMetadata?.observedAtMs
  const now = useResetCountdownClock([], true, typeof observedAtMs === 'number')
  const isStale = museRateLimits?.usageMetadata?.stale === true
  const hasWindows = Boolean(museRateLimits?.session || museRateLimits?.weekly)

  const numericRows: {
    field: NumericField
    label: string
    description: string
    min: number
    max: number
  }[] = [
    {
      field: 'inactivityThresholdMinutes',
      label: t(
        'auto.components.settings.MuseAccountsSection.inactivityThreshold',
        'Inactivity threshold (minutes)'
      ),
      description: t(
        'auto.components.settings.MuseAccountsSection.inactivityThresholdHelp',
        'Treat a cached observation as stale once it is older than this window.'
      ),
      min: MIN_MUSE_PROBE_INACTIVITY_MINUTES,
      max: MAX_MUSE_PROBE_INACTIVITY_MINUTES
    },
    {
      field: 'probeIntervalMinutes',
      label: t(
        'auto.components.settings.MuseAccountsSection.probeInterval',
        'Minimum probe interval (minutes)'
      ),
      description: t(
        'auto.components.settings.MuseAccountsSection.probeIntervalHelp',
        'Wait at least this long between automatic probe attempts for the same account.'
      ),
      min: MIN_MUSE_PROBE_INTERVAL_MINUTES,
      max: MAX_MUSE_PROBE_INTERVAL_MINUTES
    },
    {
      field: 'cooldownMinutes',
      label: t('auto.components.settings.MuseAccountsSection.cooldown', 'Probe cooldown (minutes)'),
      description: t(
        'auto.components.settings.MuseAccountsSection.cooldownHelp',
        'Minimum wait after any probe attempt before another probe may start.'
      ),
      min: MIN_MUSE_PROBE_COOLDOWN_MINUTES,
      max: MAX_MUSE_PROBE_COOLDOWN_MINUTES
    },
    {
      field: 'maxRetries',
      label: t('auto.components.settings.MuseAccountsSection.maxRetries', 'Maximum retries'),
      description: t(
        'auto.components.settings.MuseAccountsSection.maxRetriesHelp',
        'Stop automatic probing after this many consecutive failed attempts until passive usage recovers.'
      ),
      min: MIN_MUSE_PROBE_MAX_RETRIES,
      max: MAX_MUSE_PROBE_MAX_RETRIES
    }
  ]

  return (
    <div id={ACCOUNTS_MUSE_SECTION_ID} className="scroll-mt-6">
      <SettingsGroup
        title={
          <span className="flex items-center gap-2">
            <AgentIcon agent="muse" size={16} />
            {t('auto.components.settings.MuseAccountsSection.title', 'Muse')}
          </span>
        }
        description={t(
          'auto.components.settings.MuseAccountsSection.subtitle',
          'Reads subscription quota with read-only muse usage --json first. Optional low-cost probes stay off by default and never use metered API billing or Contributor Mode.'
        )}
      >
        <div data-settings-row="" className="flex items-start justify-between gap-3 py-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-xs font-medium">
                {hasWindows
                  ? t(
                      'auto.components.settings.MuseAccountsSection.quotaAvailable',
                      'Subscription quota'
                    )
                  : t(
                      'auto.components.settings.MuseAccountsSection.quotaUnavailable',
                      'Quota not yet loaded'
                    )}
              </p>
              {museRateLimits?.planType ? (
                <Badge variant="secondary">{museRateLimits.planType}</Badge>
              ) : null}
              {probeMode === 'active-probe' ? (
                <Badge variant="outline">
                  {t('auto.components.settings.MuseAccountsSection.probeBadge', 'Probe refresh')}
                </Badge>
              ) : probeMode === 'passive' && hasWindows ? (
                <Badge variant="outline">
                  {t('auto.components.settings.MuseAccountsSection.passiveBadge', 'Passive check')}
                </Badge>
              ) : null}
              {isStale ? (
                <Badge variant="secondary">
                  {t('auto.components.settings.MuseAccountsSection.staleBadge', 'Stale')}
                </Badge>
              ) : null}
            </div>
            {hasWindows ? (
              <p className="text-xs text-muted-foreground tabular-nums">
                {[
                  museRateLimits?.session
                    ? t(
                        'auto.components.settings.MuseAccountsSection.sessionUsed',
                        '5h: {{pct}}% used',
                        {
                          pct: Math.round(clampUsedPercent(museRateLimits.session.usedPercent))
                        }
                      )
                    : null,
                  museRateLimits?.weekly
                    ? t(
                        'auto.components.settings.MuseAccountsSection.weeklyUsed',
                        'Weekly: {{pct}}% used',
                        {
                          pct: Math.round(clampUsedPercent(museRateLimits.weekly.usedPercent))
                        }
                      )
                    : null,
                  observedAtMs
                    ? t(
                        'auto.components.settings.MuseAccountsSection.observedAgo',
                        'Observed {{when}}',
                        {
                          when: recomputeOn([now], () => formatTimeAgo(observedAtMs, t))
                        }
                      )
                    : null
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {museRateLimits?.error ??
                  t(
                    'auto.components.settings.MuseAccountsSection.emptyHelp',
                    'Sign in with muse login, then refresh usage to read your subscription allowance.'
                  )}
              </p>
            )}
            {hasWindows && museRateLimits?.error ? (
              <p className="text-xs text-muted-foreground">{museRateLimits.error}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={refreshMode !== null}
              onClick={() => void runRefresh(false)}
            >
              {refreshMode === 'passive' ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              {t('auto.components.settings.MuseAccountsSection.refreshUsage', 'Refresh usage')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={refreshMode !== null}
              onClick={() => void runRefresh(true)}
            >
              {refreshMode === 'probe' ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Sparkles className="size-3" />
              )}
              {t('auto.components.settings.MuseAccountsSection.probeQuota', 'Probe quota')}
            </Button>
          </div>
        </div>

        <SearchableSetting
          title={t(
            'auto.components.settings.MuseAccountsSection.enableProbeTitle',
            'Allow low-cost quota refresh probe'
          )}
          description={t(
            'auto.components.settings.MuseAccountsSection.enableProbeDescription',
            'When muse usage --json is unavailable or stale after inactivity, send a minimal subscription request ("Reply only OK") using the lowest-consumption model with minimum reasoning effort and --no-session-log.'
          )}
          keywords={SEARCH_KEYWORDS}
          className="flex items-center justify-between gap-4 py-3"
        >
          <div className="space-y-0.5">
            <Label>
              {t(
                'auto.components.settings.MuseAccountsSection.enableProbeTitle',
                'Allow low-cost quota refresh probe'
              )}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.MuseAccountsSection.enableProbeDescription',
                'When muse usage --json is unavailable or stale after inactivity, send a minimal subscription request ("Reply only OK") using the lowest-consumption model with minimum reasoning effort and --no-session-log.'
              )}
            </p>
          </div>
          <Switch
            aria-label={t(
              'auto.components.settings.MuseAccountsSection.enableProbeTitle',
              'Allow low-cost quota refresh probe'
            )}
            disabled={!canEdit || saving}
            checked={policy.enabled}
            onCheckedChange={(checked) => void savePolicy({ enabled: checked })}
          />
        </SearchableSetting>

        {policy.enabled ? (
          <SettingsGroupNestedRows>
            {numericRows.map((row) => (
              <div
                key={row.field}
                data-settings-row=""
                className="flex items-center justify-between gap-4 py-2.5"
              >
                <div className="min-w-0 space-y-0.5">
                  <Label htmlFor={`muse-probe-${row.field}`} variant="settings">
                    {row.label}
                  </Label>
                  <p className="text-xs text-muted-foreground">{row.description}</p>
                </div>
                <NumericProbeInput
                  id={`muse-probe-${row.field}`}
                  min={row.min}
                  max={row.max}
                  disabled={!canEdit || saving}
                  value={policy[row.field]}
                  onCommit={(value) => savePolicy({ [row.field]: value })}
                />
              </div>
            ))}
          </SettingsGroupNestedRows>
        ) : null}
      </SettingsGroup>
    </div>
  )
}
