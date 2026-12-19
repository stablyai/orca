import { useTranslate } from '@/i18n/use-translate'
import { formatMemoryCompact } from './resource-usage-metrics'

const LEAK_HINT_MIN_BYTES = 2 * 1024 * 1024 * 1024

/** A large Orca app with no local agents under it points at a leak; say how to free it. */
export function ResourceAppLeakHint({
  appMemory,
  localAgentMemory
}: {
  appMemory: number
  localAgentMemory: number
}): React.JSX.Element | null {
  const t = useTranslate()
  if (appMemory < LEAK_HINT_MIN_BYTES || localAgentMemory > 0) {
    return null
  }
  return (
    <p className="px-2 pb-1 text-2xs text-muted-foreground">
      {t(
        'resourceManager.appLeakHint',
        'Orca uses {{memory}} with no local agents. Reload the window (View → Reload) to free it.',
        { memory: formatMemoryCompact(appMemory) }
      )}
    </p>
  )
}
