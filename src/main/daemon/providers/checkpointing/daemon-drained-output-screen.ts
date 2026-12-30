import type { NormalBufferRows } from '../../history/restoration/durable-history-replay-emulator'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'

// eslint-disable-next-line no-control-regex -- escape sequences are what it looks for
const SCREEN_SWITCH = /\x1b(?:\[\?([\d;]*)([hl])|\[(3)J|c)/g
// eslint-disable-next-line no-control-regex -- escape sequences are what it looks for
const UNFINISHED_SEQUENCE = /\x1b(?:\[(?:\?[\d;]*|3)?)?$/
const ALTERNATE_SCREEN_MODES = new Set(['47', '1047', '1049'])

export type DrainedOutputScreen = {
  /** A full-screen program was already open when the first record was written. */
  startsInAlternate: boolean
  /** A clear in a full-screen program leaves the rows below it alone. */
  clearsNormal: boolean
}

const ENTER_ALTERNATE_SCREEN: PendingOutputRecord = { kind: 'output', data: '\x1b[?1049h' }

/**
 * Records after missing output do not say which screen they start on. The first switch tells, or live
 * without one, unless live's rows show otherwise: a shell can leave a screen it never entered.
 * `replayRows` gives the normal screen's rows after the records.
 */
export async function readDrainedOutputScreen(
  records: readonly PendingOutputRecord[],
  live: { inAlternate: boolean; readRows: () => Promise<NormalBufferRows> },
  replayRows: (records: readonly PendingOutputRecord[]) => Promise<NormalBufferRows>
): Promise<DrainedOutputScreen> {
  const switches = screenSwitches(records)
  const first = switches.find((entry) => entry.kind !== 'clear')?.kind
  let startsInAlternate = first === undefined && live.inAlternate
  if (first === 'leave') {
    const liveRows = await live.readRows()
    startsInAlternate = !endsAlike(await replayRows(records), liveRows)
    if (!startsInAlternate) {
      // Rows after the switch fit either way; only rows from before it prove a normal start.
      const { rows: rowsAfter } = await replayRows(asStartedInAlternate(records))
      const before = liveRows.rows.slice(0, Math.max(0, liveRows.rows.length - rowsAfter.length))
      startsInAlternate = new Set(before.filter((row) => row.trim() !== '')).size < 3
    }
  }
  return {
    startsInAlternate,
    // Unsure what was open before the first switch: a clear there counts.
    clearsNormal: hasNormalClear(switches, first === undefined && startsInAlternate)
  }
}

/** An escape sequence cut off at the end; the next output finishes it. */
export function unfinishedSequence(text: string): string {
  return UNFINISHED_SEQUENCE.exec(text.slice(-32))?.[0] ?? ''
}

/** A clear counts unless it surely ran in a full-screen program: rather forget rows than show cleared ones. */
export function clearsNormalScreen(
  records: readonly PendingOutputRecord[],
  startsInAlternate = false
): boolean {
  return hasNormalClear(screenSwitches(records), startsInAlternate)
}

export function switchesScreen(records: readonly PendingOutputRecord[]): boolean {
  return screenSwitches(records).some(({ kind }) => kind !== 'clear')
}

function hasNormalClear(
  switches: ReturnType<typeof screenSwitches>,
  startsInAlternate: boolean
): boolean {
  let isAlternate = startsInAlternate
  for (const { kind } of switches) {
    if (kind === 'reset' || (kind === 'clear' && !isAlternate)) {
      return true
    }
    isAlternate = kind === 'enter' || (kind === 'clear' && isAlternate)
  }
  return false
}

export function asStartedInAlternate(
  records: readonly PendingOutputRecord[]
): readonly PendingOutputRecord[] {
  return [ENTER_ALTERNATE_SCREEN, ...records]
}

/** The oldest line of each can lack its beginning, so its rows can wrap elsewhere. */
export function endsAlike(one: NormalBufferRows, other: NormalBufferRows): boolean {
  const whole = Math.min(
    one.rows.length - one.oldestLineRows,
    other.rows.length - other.oldestLineRows
  )
  const count = whole > 0 ? whole : Math.min(one.rows.length, other.rows.length)
  return Array.from({ length: count }).every(
    (_, back) => one.rows.at(-1 - back) === other.rows.at(-1 - back)
  )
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
    for (const [, modes, final, erase] of text.matchAll(SCREEN_SWITCH)) {
      if (erase) {
        found.push({ kind: 'clear' })
      } else if (modes === undefined) {
        found.push({ kind: 'reset' })
      } else if (modes.split(';').some((mode) => ALTERNATE_SCREEN_MODES.has(mode))) {
        found.push({ kind: final === 'h' ? 'enter' : 'leave' })
      }
    }
    unfinished = unfinishedSequence(text)
  }
  return found
}
