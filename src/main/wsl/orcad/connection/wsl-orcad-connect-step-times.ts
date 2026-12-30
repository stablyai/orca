/** One trace line per connect: how long each step took. Step names and milliseconds only (#87168). */
import { startSpan } from '../../../observability/tracer'

type WslConnectStep =
  | 'running-check'
  | 'prepare'
  | 'host-facts'
  | 'recovery'
  | 'install-check'
  | 'launch'
  | 'readiness'
  | 'prune'
  | 'pairing'

export type WslConnectStepReporter = (step: WslConnectStep) => void

export function trackWslConnectSteps(noBoot: boolean): {
  onStep: WslConnectStepReporter
  finish: (outcome: 'ready' | 'not-ready') => void
} {
  const startedAt = performance.now()
  const span = startSpan('wsl.host-connect', {
    attributes: { noBoot, sinceAppStartMs: Math.round(process.uptime() * 1000) }
  })
  const totals = new Map<WslConnectStep, number>()
  let current: { step: WslConnectStep; since: number } | null = null
  const endStep = (now: number): void => {
    if (current) {
      totals.set(current.step, (totals.get(current.step) ?? 0) + now - current.since)
    }
  }
  return {
    onStep: (step) => {
      const now = performance.now()
      endStep(now)
      current = { step, since: now }
    },
    finish: (outcome) => {
      const now = performance.now()
      endStep(now)
      for (const [step, ms] of totals) {
        span.setAttribute(`${step}Ms`, Math.round(ms))
      }
      span.setAttribute('totalMs', Math.round(now - startedAt))
      span.setAttribute('outcome', outcome)
      if (outcome === 'not-ready' && current) {
        span.setAttribute('endedIn', current.step)
      }
      // Never span.fail: its cause would carry the error's text.
      span.end()
    }
  }
}
