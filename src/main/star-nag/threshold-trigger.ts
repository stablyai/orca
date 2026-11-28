import { STAR_NAG_INITIAL_THRESHOLD } from '../../shared/feature-education/star-nag/star-nag-threshold'
import type { Store } from '../persistence/loading-store/store'
import type { StatsCollector } from '../stats/collector'

type ThresholdPromptInput = {
  store: Store
  stats: StatsCollector
  total: number
  promptVisible: boolean
  evaluating: boolean
  isCooldownActive: (deferredUntil: number | null | undefined) => boolean
}

export function isStarNagCooldownActive(deferredUntil: number | null | undefined): boolean {
  return typeof deferredUntil === 'number' && deferredUntil > Date.now()
}

export function ensureStarNagBaseline(store: Store, stats: StatsCollector): void {
  const ui = store.getUI()
  if (ui.starNagBaselineAgents != null) {
    return
  }
  store.updateUI({
    starNagBaselineAgents: stats.getTotalAgentsSpawned(),
    starNagNextThreshold: ui.starNagNextThreshold ?? STAR_NAG_INITIAL_THRESHOLD
  })
}

export function shouldShowStarNagThresholdPrompt(input: ThresholdPromptInput): boolean {
  if (input.promptVisible || input.evaluating) {
    return false
  }
  const ui = input.store.getUI()
  if (ui.starNagCompleted || input.isCooldownActive(ui.starNagDeferredUntil)) {
    return false
  }
  if (ui.starNagBaselineAgents == null) {
    ensureStarNagBaseline(input.store, input.stats)
    return false
  }
  const baseline = ui.starNagBaselineAgents ?? input.total
  const threshold = ui.starNagNextThreshold ?? STAR_NAG_INITIAL_THRESHOLD
  return input.total - baseline >= threshold
}
