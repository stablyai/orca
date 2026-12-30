import type { Model } from './bridge'
import { HeadlessEmulator } from '../emulation/headless-emulator'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import { buildRehydrateSequences } from '../emulation/terminal-mode-rehydrate-sequences'
import { CLOSE_OSC_LINK } from '#shared/terminal/replay/terminal-serialize-absolute-cursor'
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const partLimit = 32 * 1024 * 1024
// Allow 128 bytes of SGR plus one glyph and cursor edits per cell, with 2 MiB for other state.
export function fitsSnapshot(cols: number, rows: number, history: number) {
  return cols * (rows + history) * 160 <= partLimit - 2 * 1024 * 1024
}
let page = new Uint8Array(65536)
function erasePage() {
  page.fill(0)
  if (page.length > 1048576) {
    page = new Uint8Array(65536)
  }
}
function getPart(z: Model, part: number) {
  for (;;) {
    const n = z.api.slice_term(z.t, part, page, page.length)
    if (n >= 0) {
      return page.subarray(0, n)
    }
    if (n !== -2 || page.length >= partLimit) {
      erasePage()
      throw new Error(`part ${part} error ${n}`)
    }
    page.fill(0)
    page = new Uint8Array(page.length * 2)
  }
}
function textPart(z: Model, part: number) {
  const buf = getPart(z, part)
  try {
    return decoder.decode(buf)
  } finally {
    if (page.length > 1048576) {
      erasePage()
    } else {
      buf.fill(0)
    }
  }
}
export function needsStockRepaint(z: Model, s: TerminalSnapshot) {
  const [x, y, , , , pending] = z.stats()
  if (!s.scrollbackLines && !s.modes.alternateScreen && (x || y || pending || !s.snapshotAnsi)) {
    return false
  }
  const r = z.api.slice_term(z.t, 4, page, 1)
  page[0] = 0
  return r !== 0
}
export function snapshot(z: Model, withFrame = true): TerminalSnapshot {
  const [x, y, , cols, rows, pending, alternate] = z.stats()
  const alt = !!alternate,
    modes = z.modes()
  const pendingEscapeTailAnsi = z.partialEscapeTail
  const scrollbackAnsi = alt ? CLOSE_OSC_LINK + textPart(z, 1) : ''
  const rehydrateSequences = buildRehydrateSequences(modes, scrollbackAnsi)
  const repair = `${buildRehydrateSequences(
    { ...modes, applicationCursor: !!z.stats()[8], alternateScreen: false },
    ''
  )}\x1b[?25${z.visible ? 'h' : 'l'}`
  const raw = textPart(z, 0)
  // Only omit a byte-for-byte default screen. A blank pane can still carry a saved pen, tabs or margins.
  const idle =
    !alt &&
    !x &&
    !y &&
    !pending &&
    !z.history &&
    repair === '\x1b[?25h' &&
    raw ===
      `\x1b[3g\r\x1bH${'\x1b[8C\x1bH'.repeat(Math.floor((cols - 1) / 8))}\x1b[H${'\r\n'.repeat(rows - 1)}\x1b[1;1H\x1b[m`
  const snapshotAnsi = idle ? '' : CLOSE_OSC_LINK + raw + repair
  let frameRestoreAnsi =
    alt && withFrame ? `${CLOSE_OSC_LINK}\x1b[0m\x1b[?1049h${textPart(z, 2)}${repair}` : undefined
  if (alt && withFrame && pending) {
    const v = new HeadlessEmulator({ cols, rows, scrollback: 0 })
    try {
      if (!v.writeSync(scrollbackAnsi + rehydrateSequences + snapshotAnsi)) {
        throw new Error('frame')
      }
      frameRestoreAnsi = v.getSnapshot().frameRestoreAnsi
    } finally {
      v.dispose()
    }
  }
  return {
    snapshotAnsi,
    scrollbackAnsi,
    rehydrateSequences,
    cols,
    rows,
    modes,
    cwd: z.oscText.cwd,
    lastTitle: z.oscText.lastTitle ?? undefined,
    scrollbackLines: z.history,
    oscLinks: [],
    ...(pendingEscapeTailAnsi ? { pendingEscapeTailAnsi } : {}),
    ...(frameRestoreAnsi ? { frameRestoreAnsi } : {})
  }
}

// Use stock serialization before native escape expansion can reduce the phone's 512 KiB history window.
export function requiresStockSnapshot(s: TerminalSnapshot) {
  const budget = 512 * 1024
  const units =
    s.snapshotAnsi.length +
    s.scrollbackAnsi.length +
    s.rehydrateSequences.length +
    (s.frameRestoreAnsi?.length ?? 0) +
    (s.cwd?.length ?? 0) +
    (s.lastTitle?.length ?? 0) +
    (s.pendingEscapeTailAnsi?.length ?? 0)
  if (units > budget) {
    return true
  }
  if (6 * units + 4096 <= budget) {
    return false
  }
  return Buffer.byteLength(JSON.stringify(s)) > budget
}
