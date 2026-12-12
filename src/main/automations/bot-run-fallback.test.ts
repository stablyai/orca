import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { shouldUseAutomationFallback } from './bot-run-fallback'

const now = 5_000_000
function reading(provider: 'claude' | 'codex', usedPercent: number): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    error: null,
    updatedAt: now,
    session: null,
    weekly: { usedPercent, windowMinutes: 10080, resetsAt: now + 1_000, resetDescription: null }
  }
}

it('uses only the selected backup during a confirmed spent window and never cascades', () => {
  const claude = { agent: 'claude' as const }
  const codex = { agent: 'codex' as const }
  const usage = { claude: reading('claude', 100), codex: reading('codex', 25) }
  const read = (key: keyof typeof usage) => usage[key]
  expect(shouldUseAutomationFallback(claude, codex, read, now)).toBe(true)
  expect(shouldUseAutomationFallback(claude, codex, read, now + 1_000)).toBe(false)
  usage.codex = reading('codex', 100)
  expect(shouldUseAutomationFallback(claude, codex, read, now)).toBe(false)
  usage.claude = reading('claude', 34)
  expect(shouldUseAutomationFallback(codex, claude, read, now)).toBe(true)
  usage.claude.updatedAt = 1
  expect(shouldUseAutomationFallback(codex, claude, read, now)).toBe(false)
  usage.claude = { ...reading('claude', 0), status: 'error' }
  expect(shouldUseAutomationFallback(codex, claude, read, now)).toBe(false)
  expect(shouldUseAutomationFallback(codex, claude, () => null, now)).toBe(false)
})

it('checks the model-specific window for inherited background models and respects overrides', () => {
  const claude = { agent: 'claude' as const }
  const codex = { agent: 'codex' as const }
  const settings = { agentLaunchChoices: { claude: { model: 'claude-fable-5-2' } } }
  const usage = {
    claude: { ...reading('claude', 25), fableWeekly: reading('claude', 100).weekly },
    codex: reading('codex', 100)
  }
  const read = (key: keyof typeof usage) => usage[key]
  expect(shouldUseAutomationFallback(codex, claude, read, now, settings)).toBe(false)
  const override = { ...claude, launch: { model: 'claude-sonnet-4-6' } }
  expect(shouldUseAutomationFallback(codex, override, read, now, settings)).toBe(true)
  usage.codex = reading('codex', 10)
  expect(shouldUseAutomationFallback(claude, codex, read, now, settings)).toBe(true)
})
