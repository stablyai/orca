/** USD per million tokens; `cacheWrite` is the 5-minute rate. */
type Rates = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cacheWrite1h: number
}
type Pricing = Rates & { longContext?: Rates & { above: number } }

export type TurnUsage = {
  input: number
  output: number
  cacheRead: number
  cacheWrite5m: number
  cacheWrite1h: number
}

const rates = (input: number, output: number, cacheRead: number): Rates => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWrite1h: input * 2
})

const SONNET_4 = { ...rates(3, 15, 0.3), longContext: { ...rates(6, 22.5, 0.6), above: 200_000 } }

// Mirrors src/main/claude-usage/claude-model-pricing.ts, which this package cannot import.
const PRICING: Record<string, Pricing> = {
  'claude-fable-5-2': rates(8, 40, 0.2),
  'claude-mythos-5-2': rates(8, 40, 0.2),
  'claude-fable-5-1': rates(10, 50, 0.25),
  'claude-mythos-5-1': rates(10, 50, 0.25),
  'claude-fable-5': rates(10, 50, 1),
  'claude-mythos-5': rates(10, 50, 1),
  'claude-opus-5-6': rates(4, 20, 0.2),
  'claude-opus-5-5': rates(4, 20, 0.2),
  'claude-opus-5': rates(5, 25, 0.5),
  'claude-sonnet-5-6': rates(2, 10, 0.1),
  'claude-sonnet-5-5': rates(2, 10, 0.1),
  'claude-sonnet-5': rates(2, 10, 0.2),
  'claude-opus-4-8': rates(5, 25, 0.5),
  'claude-opus-4-7': rates(5, 25, 0.5),
  'claude-opus-4-6': rates(5, 25, 0.5),
  'claude-opus-4-5': rates(5, 25, 0.5),
  'claude-opus-4-1': rates(15, 75, 1.5),
  'claude-opus-4': rates(15, 75, 1.5),
  'claude-sonnet-4-6': rates(3, 15, 0.3),
  'claude-sonnet-4-5': SONNET_4,
  'claude-sonnet-4': SONNET_4,
  'claude-haiku-5-5': {
    ...rates(0.1, 0.5, 0.01),
    longContext: { ...rates(0.5, 2.5, 0.05), above: 100_000 }
  },
  'claude-haiku-4-5': rates(1, 5, 0.1),
  'claude-haiku-3-5': rates(0.8, 4, 0.08)
}

const MODEL_ID =
  /(?:^|[^a-z])(fable|mythos|opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2})(?![0-9a-z]))?(?![0-9])/

function pricingOf(model: string): Pricing | undefined {
  const match = MODEL_ID.exec(model.toLowerCase().replace(/\./g, '-'))
  if (!match) {
    return undefined
  }
  const [, family, major, minor] = match
  const key =
    minor === undefined || minor === '0'
      ? `claude-${family}-${major}`
      : `claude-${family}-${major}-${minor}`
  return Object.hasOwn(PRICING, key) ? PRICING[key] : undefined
}

/** Null for a model without a known price. */
export function turnCostUsd(model: string, usage: TurnUsage): number | null {
  const pricing = pricingOf(model)
  if (!pricing) {
    return null
  }
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite5m + usage.cacheWrite1h
  const applied =
    pricing.longContext && prompt > pricing.longContext.above ? pricing.longContext : pricing
  return (
    (usage.input * applied.input +
      usage.output * applied.output +
      usage.cacheRead * applied.cacheRead +
      usage.cacheWrite5m * applied.cacheWrite +
      usage.cacheWrite1h * applied.cacheWrite1h) /
    1_000_000
  )
}
