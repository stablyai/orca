import { Download } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { AppState } from '@/store/types'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const RADIUS = 8
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

function downloadPercent(status: AppState['updateStatus']): number {
  return status.state === 'downloading' ? Math.max(0, Math.min(100, Math.round(status.percent))) : 0
}

export function AppUpdateProgressRing(): React.JSX.Element {
  const percent = useAppStoreKey('updateStatus', downloadPercent)
  return (
    <span aria-hidden className="relative grid size-[18px] place-items-center text-foreground">
      <svg
        viewBox="0 0 18 18"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        className="absolute inset-0 -rotate-90"
      >
        <circle cx={9} cy={9} r={RADIUS} className="opacity-[.22]" />
        <circle
          cx={9}
          cy={9}
          r={RADIUS}
          strokeLinecap="round"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - percent / 100)}
          className="transition-[stroke-dashoffset] duration-200 motion-reduce:transition-none"
        />
      </svg>
      <Download className="size-[9px]" strokeWidth={2.4} />
    </span>
  )
}

export function AppUpdateProgressLabel({ version }: { version?: string }): string {
  const t = useTranslate()
  const percent = useAppStoreKey('updateStatus', downloadPercent)
  if (!version) {
    return t('statusBar.attention.downloading', 'Downloading… {{percent}}%', { percent })
  }
  return t(
    'auto.components.status.bar.UpdateStatusSegment.248ee5d8ef',
    'Orca v{{value0}} downloading… {{value1}}%',
    { value0: version, value1: percent }
  )
}
