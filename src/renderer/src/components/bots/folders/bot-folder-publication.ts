import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { validPairs, type FoldResults } from './bot-folder-settlement'

// Only main publishes. A native UI update can arrive late or never arrive at all.
export const key = `${BOT_FOLDER_KEY}.handoff`
export const reset = JSON.stringify({ sent: [], reset: true })
export type Members = readonly (readonly [string, string])[]
export type Choice = {
  id: string
  folded: boolean
  inheritedFrom?: boolean
  clickedAt?: number
  reversedAt?: number
}
export type Handoff = { members: Members; choices: Choice[] }
export type Departure = FoldResults & {
  transfer: string
  handoff?: Handoff
  manual?: string[]
}
type Publication = { live?: Handoff; sent: Departure[]; latest?: string; invalid?: Set<string> }

export function matchesCandidate(
  { clickedAt, folded, reversedAt }: Choice,
  transfer?: string,
  candidate?: boolean
): boolean {
  const at = Number(transfer?.split(':')[2])
  // Older host ids have no capture time.
  return (
    !(clickedAt !== undefined && clickedAt > at) &&
    (candidate === undefined ||
      candidate === folded ||
      (reversedAt !== undefined && reversedAt <= at))
  )
}

function validHandoff(value: Handoff | undefined): boolean {
  return (
    value === undefined ||
    (validPairs(value?.members, 'string') &&
      Array.isArray(value.choices) &&
      value.choices.every(
        (choice) =>
          typeof choice?.id === 'string' &&
          typeof choice.folded === 'boolean' &&
          (choice.clickedAt === undefined || Number.isFinite(choice.clickedAt)) &&
          (choice.reversedAt === undefined ||
            (Number.isFinite(choice.reversedAt) &&
              choice.clickedAt !== undefined &&
              choice.reversedAt >= choice.clickedAt)) &&
          (choice.inheritedFrom === undefined || typeof choice.inheritedFrom === 'boolean')
      ))
  )
}

export function publication(record?: string | null): Publication | undefined {
  try {
    const raw = record === undefined ? localStorage.getItem(key) : record
    const state: Publication | undefined = raw ? JSON.parse(raw) : undefined
    if (
      !Array.isArray(state?.sent) ||
      !validHandoff(state.live) ||
      (state.latest !== undefined && typeof state.latest !== 'string')
    ) {
      return undefined
    }
    const invalid = new Set<string>()
    const entries = state.sent.filter((entry) => {
      if (typeof entry?.transfer !== 'string') {
        return false
      }
      const valid =
        validHandoff(entry.handoff) &&
        (entry.settled === undefined || validPairs(entry.settled, 'boolean')) &&
        (entry.branches === undefined || validPairs(entry.branches, 'string')) &&
        (entry.manual === undefined ||
          (Array.isArray(entry.manual) && entry.manual.every((id) => typeof id === 'string')))
      if (!valid) {
        invalid.add(entry.transfer)
      }
      return valid
    })
    return { ...state, sent: entries, invalid }
  } catch {
    return undefined
  }
}

export function departure(state: Publication | undefined, transfer: string): Departure | undefined {
  const exact = state?.sent.find((entry) => entry?.transfer === transfer)
  if (exact || typeof state?.latest !== 'string' || state.invalid?.has(transfer)) {
    return exact
  }
  return processedTransfer(state.latest, transfer) ? { transfer } : undefined
}

export function processedTransfer(latest: string | undefined, transfer: string): boolean {
  if (!latest) {
    return false
  }
  const [session, sequence] = transfer.split(':')
  const [current, latestSequence] = latest.split(':')
  return session === current && Number(sequence) <= Number(latestSequence)
}
