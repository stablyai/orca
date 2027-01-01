import type { PredictionReport } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import { predictionMetrics, type PredictionUsage } from './session-prediction'

let last: PredictionReport | undefined
const totals = { displayed: 0, accepted: 0, attempts: 0, metered: 0, priced: 0, knownCostUsd: 0 }

function modelLabel(value?: string) {
  return value &&
    /^[\w-][\w.:+/-]{0,255}$/.test(value) &&
    !value.includes('..') &&
    !value.includes('//') &&
    !/(^|\/)[a-z]:\//i.test(value)
    ? value
    : undefined
}

export function latestPredictionReport() {
  return last && { ...last, totals: { ...totals } }
}

export function recordSuggestionFeedback(displayed: boolean, accepted: boolean) {
  if (displayed) {
    totals.displayed++
  }
  if (accepted) {
    totals.accepted++
  }
}

export function reportPrediction(report: PredictionReport, usage?: PredictionUsage) {
  const { input, output, cacheRead, cacheWrite } = usage ?? {}
  const { cacheHit, costUsd } = predictionMetrics(usage)
  if (['suggestion', 'failed', 'empty', 'model-mismatch', 'cancelled'].includes(report.status)) {
    totals.attempts++
    if (cacheHit !== undefined && output !== undefined) {
      totals.metered++
    }
    if (costUsd !== undefined) {
      totals.priced++
      totals.knownCostUsd += costUsd
    }
  }
  last = {
    ...report,
    agent: modelLabel(report.agent) ?? 'unknown',
    requested: modelLabel(report.requested),
    actual: modelLabel(report.actual),
    effort: modelLabel(report.effort),
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheHit,
    costBasis: usage?.cost ? (usage.cost.estimated ? 'estimate' : 'agent') : undefined,
    costUsd
  }
}
