import { toast } from 'sonner'
import type { GlobalRulesTargetState } from '../../../../../shared/global-rules/global-rules-types'

export function globalRulesErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback
}

export function toastGlobalRulesError(error: unknown, fallback: string): void {
  toast.error(globalRulesErrorMessage(error, fallback))
}

export function partitionGlobalRulesTargets(all: readonly GlobalRulesTargetState[]) {
  const primaryTargets: GlobalRulesTargetState[] = []
  const otherTargets: GlobalRulesTargetState[] = []
  for (const entry of all) {
    if (entry.installed || entry.status !== 'unlinked') {
      primaryTargets.push(entry)
    } else {
      otherTargets.push(entry)
    }
  }
  const linkableDetected = primaryTargets.filter(
    (entry) => entry.installed && (entry.status === 'unlinked' || entry.status === 'stale-copy')
  )
  return { primaryTargets, otherTargets, linkableDetected }
}
