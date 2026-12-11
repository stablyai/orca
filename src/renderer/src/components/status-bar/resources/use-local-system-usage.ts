import { useEffect, useState } from 'react'
import type { LocalSystemUsage } from '../../../../../shared/diagnostics/process-stats-types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'

const GIB_FORMAT = { maximumFractionDigits: 1 }
const PERCENT_FORMAT: Intl.NumberFormatOptions = { style: 'percent', maximumFractionDigits: 0 }

export function useLocalSystemUsage(visible: boolean): { label: string; detail: string } | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [usage, setUsage] = useState<LocalSystemUsage | null>(null)
  useEffect(() => {
    if (!visible) {
      setUsage(null)
      return
    }
    let disposed = false
    const stop = installWindowVisibilityTimeoutPoller({
      getDelayMs: () => 2_000,
      cooldownMs: 1_000,
      run: async () => {
        const sample = await window.api.memory.readLocalSystemUsage().catch(() => null)
        if (!disposed) {
          setUsage(sample)
        }
      }
    })
    return () => {
      disposed = true
      stop()
    }
  }, [visible])

  if (!visible) {
    return null
  }
  const percent = uiNumberFormat(PERCENT_FORMAT, locale)
  const gib = uiNumberFormat(GIB_FORMAT, locale)
  const cpu = usage?.cpuPercent != null ? percent.format(usage.cpuPercent / 100) : '—'
  const memory = usage?.memory
  const ram = memory ? percent.format(memory.usedKiB / memory.totalKiB) : '—'
  return {
    label: t('resourceManager.systemUsagePercentages', 'CPU {{cpu}} · RAM {{ram}}', { cpu, ram }),
    detail: t('resourceManager.localSystemUsage', 'Local CPU {{cpu}} · RAM {{memory}}', {
      cpu,
      memory: memory
        ? t('resourceManager.usedOfTotalGiB', '{{used}}/{{total}} GiB ({{percent}})', {
            used: gib.format(memory.usedKiB / 1024 ** 2),
            total: gib.format(memory.totalKiB / 1024 ** 2),
            percent: ram
          })
        : '—'
    })
  }
}
