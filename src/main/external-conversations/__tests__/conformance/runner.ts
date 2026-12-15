// Conformance runner enforcing section 5.2 rules:
// 1. Pass, 2. Capability-skip (and its fallback must pass), or 3. Listed in known-gaps (fails if now passing).
import { missingCapabilities, type AdapterId, type ChatCapabilities } from './capabilities'
import type { ConformanceDriverFactory, ConformanceScenario, KnownGap } from './contract'
import { evaluateExpectations } from './expectations'

export type ScenarioOutcome = 'passed' | 'capability_skip' | 'known_gap'

export type ScenarioRunResult = {
  adapter: AdapterId
  scenario: string
  outcome: ScenarioOutcome
  detail?: string
}

export function findKnownGap(
  gaps: readonly KnownGap[],
  adapter: AdapterId,
  scenarioId: string
): KnownGap | undefined {
  return gaps.find((gap) => gap.adapter === adapter && gap.scenario === scenarioId)
}

async function executeScenarioOnce(
  factory: ConformanceDriverFactory,
  scenario: ConformanceScenario
): Promise<{ ok: true } | { ok: false; error: Error }> {
  const driver = await factory.create(scenario.setup)
  try {
    for (const step of scenario.steps) {
      await driver.runStep(step)
    }
    const observation = await driver.observe()
    evaluateExpectations(observation, scenario.expect)
    return { ok: true }
  } catch (caught: unknown) {
    const error = caught instanceof Error ? caught : new Error(String(caught))
    return { ok: false, error }
  } finally {
    await driver.cleanup()
  }
}

export async function runConformanceScenario(
  factory: ConformanceDriverFactory,
  scenario: ConformanceScenario,
  allScenarios: readonly ConformanceScenario[],
  knownGaps: readonly KnownGap[],
  fallbackPassCache?: Map<string, boolean>
): Promise<ScenarioRunResult> {
  const adapter = factory.adapter
  const gap = findKnownGap(knownGaps, adapter, scenario.id)
  const missing = missingCapabilities(factory.capabilities, scenario.needs)

  if (missing.length > 0) {
    if (gap) {
      throw new Error(
        `Known gap "${adapter} / ${scenario.id}" (${gap.issue}) is already capability-skipped (missing: ${missing.join(', ')}) — remove it from known-gaps.ts.`
      )
    }
    if (!scenario.fallback) {
      throw new Error(
        `Scenario "${scenario.id}" skipped by capability on "${adapter}" (missing: ${missing.join(', ')}) must declare a fallback scenario.`
      )
    }
    const fallback = allScenarios.find((entry) => entry.id === scenario.fallback)
    if (!fallback) {
      throw new Error(`Scenario "${scenario.id}" names missing fallback "${scenario.fallback}".`)
    }
    const fallbackMissing = missingCapabilities(factory.capabilities, fallback.needs)
    if (fallbackMissing.length > 0) {
      throw new Error(
        `Fallback "${fallback.id}" for "${scenario.id}" is also capability-skipped on "${adapter}" (missing: ${fallbackMissing.join(', ')}).`
      )
    }
    const cacheKey = `${adapter}:${fallback.id}`
    let fallbackPassed = fallbackPassCache?.get(cacheKey)
    if (fallbackPassed === undefined) {
      const fallbackResult = await executeScenarioOnce(factory, fallback)
      fallbackPassed = fallbackResult.ok
      fallbackPassCache?.set(cacheKey, fallbackPassed)
      if (!fallbackResult.ok) {
        throw new Error(
          `Scenario "${scenario.id}" skipped by capability on "${adapter}", so fallback "${fallback.id}" must pass, but it failed: ${fallbackResult.error.message}`
        )
      }
    } else if (!fallbackPassed) {
      throw new Error(
        `Scenario "${scenario.id}" skipped by capability on "${adapter}", so fallback "${fallback.id}" must pass.`
      )
    }
    return {
      adapter,
      scenario: scenario.id,
      outcome: 'capability_skip',
      detail: `missing ${missing.join(', ')}; fallback ${fallback.id} passed`
    }
  }

  const result = await executeScenarioOnce(factory, scenario)
  if (result.ok) {
    if (gap) {
      throw new Error(
        `Known gap "${adapter} / ${scenario.id}" (${gap.issue}) now passes — remove me from known-gaps.ts.`
      )
    }
    return { adapter, scenario: scenario.id, outcome: 'passed' }
  }

  if (gap) {
    if (!gap.issue.trim()) {
      throw new Error(
        `Known gap "${adapter} / ${scenario.id}" must cite an issue or item reference.`
      )
    }
    return {
      adapter,
      scenario: scenario.id,
      outcome: 'known_gap',
      detail: `${gap.issue}: ${result.error.message}`
    }
  }

  throw new Error(
    `Conformance failure on "${adapter} / ${scenario.id}" (not capability-skipped and not in known-gaps.ts): ${result.error.message}`
  )
}

/** Static catalog checks run across all registered adapters to catch stale or broken metadata. */
export function validateConformanceCatalog(
  capabilitiesByAdapter: Readonly<Record<AdapterId, ChatCapabilities>>,
  scenarios: readonly ConformanceScenario[],
  knownGaps: readonly KnownGap[]
): void {
  const scenarioIds = new Set<string>()
  for (const scenario of scenarios) {
    if (scenarioIds.has(scenario.id)) {
      throw new Error(`Duplicate scenario id "${scenario.id}".`)
    }
    scenarioIds.add(scenario.id)
  }
  const seenGaps = new Set<string>()
  for (const gap of knownGaps) {
    if (!scenarioIds.has(gap.scenario)) {
      throw new Error(`Known gap references unknown scenario "${gap.scenario}".`)
    }
    if (!gap.issue.trim()) {
      throw new Error(`Known gap "${gap.adapter} / ${gap.scenario}" has an empty issue reference.`)
    }
    const key = `${gap.adapter}:${gap.scenario}`
    if (seenGaps.has(key)) {
      throw new Error(`Duplicate known-gap entry "${key}".`)
    }
    seenGaps.add(key)
    const scenario = scenarios.find((s) => s.id === gap.scenario)!
    const caps = capabilitiesByAdapter[gap.adapter]
    const missing = missingCapabilities(caps, scenario.needs)
    if (missing.length > 0) {
      throw new Error(
        `Known gap "${key}" targets a capability-skipped scenario (missing: ${missing.join(', ')}) — remove it.`
      )
    }
  }
  for (const scenario of scenarios) {
    for (const [adapter, caps] of Object.entries(capabilitiesByAdapter)) {
      const missing = missingCapabilities(caps, scenario.needs)
      if (missing.length > 0 && !scenario.fallback) {
        throw new Error(
          `Scenario "${scenario.id}" is skipped on "${adapter}" without a declared fallback.`
        )
      }
      if (scenario.fallback && !scenarioIds.has(scenario.fallback)) {
        throw new Error(
          `Scenario "${scenario.id}" references unknown fallback "${scenario.fallback}".`
        )
      }
    }
  }
}
