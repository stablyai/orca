/* oxlint-disable no-control-regex -- terminal grammars contain control characters by definition */

// Sending text a view scrapes for PR links, agent status or errors a second time beats missing it.
const SCRAPED_TEXT = /\/pull\/|Command Code|Ask your question|state db backfill/i

const PAINTED = /[^\x07\x0e\x0f\x1b\x80-\x9f]+/y
const BELL_OR_SHIFT = /[\x07\x0e\x0f]/y
const CSI = /\x1b\[([<=>?]?)([\d:;]*)([ -/]*[@-~])/y
const OSC = /\x1b\](\d*)[^\x07\x18\x1a\x1b\x80-\x9f]*(?:\x07|\x1b\\)/y
const DCS_REQUEST = /\x1bP[$+]q[^\x07\x18\x1a\x1b\x80-\x9f]*\x1b\\/y
const CHARSET = /\x1b[(-+\-./][0-~]/y
const CURSOR_ESCAPE = /\x1b[78=>DEHM\\]/y
const CUT_SEQUENCE = /\x1b(?:\[[ -?]*|[\]PX^_][^\x07\x18\x1a\x1b\x80-\x9f]*\x1b?|[ -/]*)$/y

const SCREEN_CSI = new Set(
  "@|A|B|C|D|E|F|G|H|I|J|K|L|M|P|S|T|X|Z|`|a|b|d|e|f|g|m|r|s|u|?J|?K| @| A|'}|'~|<u|=u|>u".split(
    '|'
  )
)
const EFFECT_CSI = new Set('c|=c|>c|n|?n|$p|?$p|t|?S|>q|?u|?m|>m| q|"q'.split('|'))
const SCREEN_MODES = new Set(['4'])
const SCREEN_PRIVATE_MODES = new Set(
  '1 3 6 7 9 25 45 47 66 1000 1002 1003 1005 1006 1015 1016 1047 1048 1049'.split(' ')
)

export type CoveredEffects = {
  /** What acts on the view without painting: queries, bells, titles, clipboard, modes the snapshot lacks. */
  effects: string
  /** A sequence the snapshot ends inside, for the output after it to finish. */
  cutSequence: string
}

/** Strips output down to what a snapshot of its screen does not carry; null when only sending it whole loses nothing. */
export function extractCoveredEffects(output: string): CoveredEffects | null {
  if (SCRAPED_TEXT.test(output)) {
    return null
  }
  let effects = ''
  let offset = 0
  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = offset
    const found = pattern.exec(output)
    if (found) {
      offset = pattern.lastIndex
    }
    return found
  }
  while (offset < output.length) {
    if (match(PAINTED) || match(CURSOR_ESCAPE)) {
      continue
    }
    const csi = match(CSI)
    if (csi) {
      const kept = keptCsi(csi)
      if (kept === null) {
        return null
      }
      effects += kept
      continue
    }
    const osc = match(OSC)
    if (osc) {
      // Images are drawn from here, not from the snapshot; it does carry the open link.
      if (osc[1] === '1337') {
        return null
      }
      effects += osc[1] === '8' ? '' : osc[0]
      continue
    }
    const other = match(BELL_OR_SHIFT) ?? match(DCS_REQUEST) ?? match(CHARSET)
    if (other) {
      effects += other[0]
      continue
    }
    const cut = match(CUT_SEQUENCE)
    return cut ? { effects, cutSequence: cut[0] } : null
  }
  return { effects, cutSequence: '' }
}

function keptCsi([sequence, marker = '', params = '', final = '']: RegExpExecArray): string | null {
  if ((final === 'h' || final === 'l') && (marker === '' || marker === '?')) {
    const screenModes = marker ? SCREEN_PRIVATE_MODES : SCREEN_MODES
    const kept = params.split(';').filter((mode) => !screenModes.has(String(Number(mode))))
    return kept.length > 0 ? `\x1b[${marker}${kept.join(';')}${final}` : ''
  }
  if (SCREEN_CSI.has(marker + final)) {
    return ''
  }
  return EFFECT_CSI.has(marker + final) ? sequence : null
}
