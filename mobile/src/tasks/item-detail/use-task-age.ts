import { useSharedNowSnapshot } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { formatUpdatedAt } from './mobile-tasks-item-mapping'

/** `formatUpdatedAt` that keeps counting while it is on screen; empty without a date. */
export function useTaskAge(value: string): string {
  const t = useMobileTranslation()
  return useSharedNowSnapshot(60_000, (now) => formatUpdatedAt(value, t, now), Boolean(value))
}
