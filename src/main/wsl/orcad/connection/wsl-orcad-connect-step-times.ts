/** One trace line per connect: how long each step took. Step names and milliseconds only (#87168). */
import type { WslHostFailedStep } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import { startSpan } from '../../../observability/tracer'
import { noteWslHostFailedStep } from '../../host-lifecycle/wsl-host-failure-note'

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

const FAILED_STEP: Record<WslConnectStep, WslHostFailedStep> = {
  'running-check': 'running_check',
  prepare: 'prepare',
  'host-facts': 'host_facts',
  recovery: 'recovery',
  'install-check': 'install_check',
  launch: 'launch',
  readiness: 'readiness',
  prune: 'prune',
  pairing: 'pairing'
}

export type WslConnectStepReporter = (step: WslConnectStep) => void

export function trackWslConnectSteps(noBoot: boolean): {
  onStep: WslConnectStepReporter
  finish: (outcome: 'ready' | 'not-ready', error?: unknown) => void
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
    finish: (outcome, error) => {
      const now = performance.now()
      endStep(now)
      for (const [step, ms] of totals) {
        span.setAttribute(`${step}Ms`, Math.round(ms))
      }
      span.setAttribute('totalMs', Math.round(now - startedAt))
      span.setAttribute('outcome', outcome)
      if (outcome === 'not-ready' && current) {
        span.setAttribute('endedIn', current.step)
        noteWslHostFailedStep(error, FAILED_STEP[current.step])
      }
      // Never span.fail: its cause would carry the error's text.
      span.end()
    }
  }
}
