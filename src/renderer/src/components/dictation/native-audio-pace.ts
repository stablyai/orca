import { DICTATION_SAMPLE_RATE } from '../../../../shared/rpc-contract/speech/speech-params'

const FRAME = DICTATION_SAMPLE_RATE / 100
const STEP = 25
const RADIUS = 125

// Measure 30 ms of energy every 10 ms. Prominent peaks approximate speech rhythm.
function energyLevels(input: Float32Array): number[] {
  const levels: number[] = []
  for (let start = 0; start + 3 * FRAME <= input.length; start += FRAME) {
    let energy = 0
    for (let i = start; i < start + 3 * FRAME; i++) {
      energy += input[i] * input[i]
    }
    levels.push(10 * Math.log10(1e-10 + energy / (3 * FRAME)))
  }
  return levels
}

function prominentPeaks(levels: number[], gate: number): number[] {
  const peaks: number[] = []
  for (let i = 6; i < levels.length - 6; i++) {
    const level = levels[i]
    if (level < gate || level < Math.max(...levels.slice(i - 4, i + 5))) {
      continue
    }
    const left = Math.min(...levels.slice(i - 6, i))
    const right = Math.min(...levels.slice(i + 1, i + 7))
    if (level - Math.max(left, right) < 3) {
      continue
    }
    const previous = peaks.at(-1)
    if (previous === undefined || i - previous >= 9) {
      peaks.push(i)
    } else if (level > levels[previous]) {
      peaks[peaks.length - 1] = i
    }
  }
  return peaks
}

function targetSpeeds(input: Float32Array, limit: number): number[] {
  const levels = energyLevels(input)
  if (levels.length < 45) {
    return [1]
  }
  const sorted = levels.slice().sort((a, b) => a - b)
  const gate = sorted[Math.floor(sorted.length * 0.95)] - 25
  const peaks = prominentPeaks(levels, gate)
  const speeds: number[] = []
  for (let center = 0; center < levels.length; center += STEP) {
    const start = Math.max(0, center - RADIUS)
    const end = Math.min(levels.length, center + RADIUS)
    const active = levels.slice(start, end).filter((level) => level >= gate).length
    const count = peaks.filter((peak) => peak >= start && peak < end).length
    // Aim for nine peaks per active second. Stay conservative with little evidence.
    const target = active < 45 || count < 3 ? 1.25 : 9 / ((count * 100) / active)
    speeds.push(Math.min(limit, Math.max(1, target)))
  }
  return speeds.map((_, index) => {
    const nearby = speeds.slice(Math.max(0, index - 2), index + 3).sort((a, b) => a - b)
    return nearby[Math.floor(nearby.length / 2)]
  })
}

// Map output hops to source samples. A removed pause separates independent analysis windows.
export function adaptivePositions(
  input: Float32Array,
  limit: number,
  breaks: readonly number[]
): number[] {
  const positions = [0]
  let position = 0
  let start = 0
  let speed: number | undefined
  for (const end of [...breaks, input.length]) {
    const targets = targetSpeeds(input.subarray(start, end), limit)
    speed ??= targets[0]
    while (position < end) {
      const index = Math.floor((position - start) / (STEP * FRAME))
      const target = targets[Math.min(index, targets.length - 1)]
      speed += Math.max(-0.05, Math.min(0.05, target - speed))
      position += FRAME * speed
      positions.push(position)
    }
    start = end
  }
  return positions
}
