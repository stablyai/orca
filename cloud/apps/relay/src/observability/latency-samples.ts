// Algorithm R: every sample in the window keeps an equal chance of being kept.
export function keepInReservoir(
  samples: number[],
  observedBefore: number,
  value: number,
  limit: number
): void {
  if (samples.length < limit) {
    samples.push(value)
    return
  }
  const slot = Math.floor(Math.random() * (observedBefore + 1))
  if (slot < limit) {
    samples[slot] = value
  }
}

function ascending(values: number[]): number[] {
  return [...values].sort((left, right) => left - right)
}

// Holes and NaN land past the requested rank, so the fallback still applies.
function nearestRank(sorted: number[], percentileRank: number): number {
  return sorted[Math.ceil(percentileRank * sorted.length) - 1] ?? 0
}

export function percentile(values: number[], percentileRank: number): number {
  if (values.length === 0) {
    return 0
  }
  return nearestRank(ascending(values), percentileRank)
}

export function roundMs(value: number): number {
  return Number(value.toFixed(3))
}

// Fold maximum to avoid spreading unbounded samples onto the stack; zero seed also preserves negative/NaN behavior.
export function latencySummary(samples: number[]): {
  p50: number
  p95: number
  p99: number
  max: number
} {
  const sorted = samples.length === 0 ? samples : ascending(samples)
  return {
    p50: roundMs(nearestRank(sorted, 0.5)),
    p95: roundMs(nearestRank(sorted, 0.95)),
    p99: roundMs(nearestRank(sorted, 0.99)),
    max: roundMs(samples.reduce((highest, sample) => Math.max(highest, sample), 0))
  }
}
