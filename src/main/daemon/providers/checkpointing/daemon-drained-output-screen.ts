import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'

// eslint-disable-next-line no-control-regex -- escape sequences are what it looks for
const SCREEN_SWITCH = /\x1b(?:\[\?([\d;]*)([hl])|c)/g
// eslint-disable-next-line no-control-regex -- escape sequences are what it looks for
const UNFINISHED_SEQUENCE = /\x1b(?:\[(?:\?[\d;]*)?)?$/
const ALTERNATE_SCREEN_MODES = new Set(['47', '1047', '1049'])

export type DrainedOutputScreen = {
  /** A full-screen program was already open when the first record was written. */
  startsInAlternate: boolean
  /** A clear in a full-screen program leaves the rows below it alone. */
  clearsNormal: boolean
}

/** Records after missing output do not say which screen they start on; the first switch does, or live. */
export function readDrainedOutputScreen(
  records: readonly PendingOutputRecord[],
  liveInAlternate: boolean
): DrainedOutputScreen {
  const switches = screenSwitches(records)
  const first = switches.find((entry) => entry.kind !== 'clear')
  const startsInAlternate = first ? first.kind === 'leave' : liveInAlternate
  let isAlternate = startsInAlternate
  let clearsNormal = false
  for (const { kind } of switches) {
    if (kind === 'clear') {
      clearsNormal ||= !isAlternate
    } else {
      isAlternate = kind === 'enter'
    }
  }
  return { startsInAlternate, clearsNormal }
}

function screenSwitches(
  records: readonly PendingOutputRecord[]
): { kind: 'enter' | 'leave' | 'reset' | 'clear' }[] {
  const found: { kind: 'enter' | 'leave' | 'reset' | 'clear' }[] = []
  let unfinished = ''
  for (const record of records) {
    if (record.kind === 'clear') {
      found.push({ kind: 'clear' })
    }
    if (record.kind !== 'output') {
      continue
    }
    const text = unfinished + record.data
    for (const [, modes, final] of text.matchAll(SCREEN_SWITCH)) {
      if (modes === undefined) {
        found.push({ kind: 'reset' })
      } else if (modes.split(';').some((mode) => ALTERNATE_SCREEN_MODES.has(mode))) {
        found.push({ kind: final === 'h' ? 'enter' : 'leave' })
      }
    }
    unfinished = UNFINISHED_SEQUENCE.exec(text)?.[0] ?? ''
  }
  return found
}
