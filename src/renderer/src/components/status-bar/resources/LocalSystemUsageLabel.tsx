import { useEffect, useState } from 'react'
import type { LocalSystemUsage } from '../../../../../shared/diagnostics/process-stats-types'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { formatCpu } from './popover/resource-usage-metrics'

const GIB_FORMAT = { maximumFractionDigits: 1 }

export function LocalSystemUsageLabel({ id }: { id: string }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [usage, setUsage] = useState<LocalSystemUsage | null>(null)
  useEffect(() => {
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
  }, [])

  const gib = uiNumberFormat(GIB_FORMAT, locale)
  const memory = usage?.memory
  return (
    <span id={id} className="text-2xs tabular-nums text-muted-foreground">
      {t('resourceManager.localSystemUsage', 'Local CPU {{cpu}} · RAM {{memory}}', {
        cpu: usage?.cpuPercent != null ? formatCpu(usage.cpuPercent) : '—',
        memory: memory
          ? t('resourceManager.usedOfTotalGiB', '{{used}}/{{total}} GiB', {
              used: gib.format(memory.usedKiB / 1024 ** 2),
              total: gib.format(memory.totalKiB / 1024 ** 2)
            })
          : '—'
      })}
    </span>
  )
}
