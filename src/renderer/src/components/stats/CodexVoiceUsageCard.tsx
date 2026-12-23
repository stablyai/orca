import { useEffect } from 'react'
import { Gauge, Mic, Timer } from 'lucide-react'
import type { RateLimitWindow } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  summarizeCodexVoiceUsage,
  useCodexVoiceUsageLedger
} from '../native-chat/voice/codex-voice-usage-ledger'
import { NativeChatVoiceBetaBadge } from '../native-chat/voice/NativeChatVoiceBetaBadge'
import { StatCard } from './StatCard'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

function formatMinutes(ms: number, intlLocale: string): string {
  const minutes = ms / 60_000
  return minutes < 10 && minutes > 0
    ? minutes.toLocaleString(intlLocale, { maximumFractionDigits: 1 })
    : Math.round(minutes).toLocaleString(intlLocale)
}

function leftPercent(window: RateLimitWindow | null | undefined): string | null {
  return window ? `${Math.max(0, Math.round(100 - window.usedPercent))}%` : null
}

/** Codex reports no voice minutes, so this counts live call time here beside the shared limit. */
export function CodexVoiceUsageCard(): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const ledger = useCodexVoiceUsageLedger()
  const usage = summarizeCodexVoiceUsage(ledger)
  const codexLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.codex)
  const fetchRateLimits = appStoreActions.fetchRateLimits
  useEffect(() => {
    void fetchRateLimits()
  }, [fetchRateLimits])
  const sessionLeft = leftPercent(codexLimits?.session)
  const weeklyLeft = leftPercent(codexLimits?.weekly)
  const unit = t('components.stats.codexVoiceUsage.minutes', 'min')
  return (
    <section
      className="space-y-2"
      aria-label={t('components.stats.codexVoiceUsage.title', 'Voice mode')}
    >
      <h3 className="flex items-center gap-2 px-1 text-sm font-medium text-foreground">
        {t('components.stats.codexVoiceUsage.title', 'Voice mode')}
        <NativeChatVoiceBetaBadge />
      </h3>
      <div className="grid gap-3 md:grid-cols-3">
        <StatCard
          label={t('components.stats.codexVoiceUsage.today', 'Voice today')}
          value={`${formatMinutes(usage.todayMs, intlLocale)} ${unit}`}
          icon={<Mic className="size-4" />}
        />
        <StatCard
          label={t('components.stats.codexVoiceUsage.last7Days', 'Voice, last 7 days')}
          value={`${formatMinutes(usage.last7DaysMs, intlLocale)} ${unit}`}
          icon={<Timer className="size-4" />}
        />
        <StatCard
          label={t('components.stats.codexVoiceUsage.limitLeft', 'Codex limit left (5 h / week)')}
          value={sessionLeft || weeklyLeft ? `${sessionLeft ?? '–'} / ${weeklyLeft ?? '–'}` : '–'}
          icon={<Gauge className="size-4" />}
        />
      </div>
      <p className="px-1 text-xs text-muted-foreground">
        {t(
          'components.stats.codexVoiceUsage.note',
          'Codex does not report remaining voice minutes. Voice time is counted on this device and shares the Codex limit above.'
        )}
      </p>
    </section>
  )
}
