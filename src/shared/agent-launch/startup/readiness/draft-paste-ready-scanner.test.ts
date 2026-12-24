import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDraftPasteReadyScanner } from './draft-paste-ready-scanner'
import { createDraftPasteReadyScannerGroup } from './draft-paste-ready-scanner-group'
import type { DraftPasteReadySignal } from '../../catalog/tui-agent-config-types'

// Anchorless bob-composer-prompt has no anchored legacy equivalent; its own block covers it.
type SingleSignal = Exclude<
  DraftPasteReadySignal,
  'opencode-agent-row' | 'codex-composer-prompt' | 'bob-composer-prompt'
>

const SGR_RUN = '(?:\\x1b\\[[0-9;:]*m)*'
const ANTIGRAVITY_RE = new RegExp(
  `\\? for shortcuts|─{8}${SGR_RUN}\\r?\\n${SGR_RUN}>(?:\\s+[A-Za-z][A-Za-z-]*\\s+mode:[^\\n]*)?${SGR_RUN}\\r?\\n${SGR_RUN}─{8}`
)
const COPILOT_RE = new RegExp(`─{8}${SGR_RUN}\\r*\\n${SGR_RUN}❯`)

type LegacySpec = {
  markerAnchors: readonly { enter: string; exit: string }[] | null
  marker: string | RegExp | null
  quietAnchor: string | null
}

const LEGACY_SPECS: Record<SingleSignal, LegacySpec> = {
  'render-cursor-after-bracketed-paste': {
    markerAnchors: [{ enter: '\x1b[?2004h', exit: '\x1b[?2004l' }],
    marker: '\x1b[?25h',
    quietAnchor: null
  },
  'grok-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?1049h', exit: '\x1b[?1049l' }],
    marker: '❯',
    quietAnchor: '\x1b[?2004h'
  },
  'dsh-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?1049h', exit: '\x1b[?1049l' }],
    marker: '❯',
    quietAnchor: '\x1b[?2004h'
  },
  'claude-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?2031h', exit: '\x1b[?2031l' }],
    marker: '❯\u00a0',
    quietAnchor: '\x1b[?2004h'
  },
  'zcode-composer-prompt': {
    markerAnchors: [
      { enter: '\x1b[?1049h', exit: '\x1b[?1049l' },
      { enter: '\x1b[?2026h\x1b[2J', exit: '\x1b[?2026l' }
    ],
    marker: '╭',
    quietAnchor: '\x1b[?2004h'
  },
  'antigravity-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?2004h', exit: '\x1b[?2004l' }],
    marker: ANTIGRAVITY_RE,
    quietAnchor: null
  },
  'copilot-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?1049h', exit: '\x1b[?1049l' }],
    marker: COPILOT_RE,
    quietAnchor: '\x1b[?2004h'
  },
  'render-quiet-after-bracketed-paste': {
    markerAnchors: null,
    marker: null,
    quietAnchor: '\x1b[?2004h'
  }
}

/** Exact pre-prefilter single-signal scanner copied as a differential oracle. */
function createLegacySingleSignalScanner(signal: SingleSignal) {
  let quietCarry = ''
  let sawQuietAnchor = false
  const { markerAnchors, marker, quietAnchor } = LEGACY_SPECS[signal]
  const states =
    marker === null
      ? []
      : (markerAnchors ?? []).map((v) => ({
          ...v,
          marker,
          carryChars: Math.max(v.enter.length, v.exit.length) - 1,
          sawMarkerAnchor: false,
          postAnchorRecent: '',
          anchorCarry: ''
        }))
  const scanVariant = (state: (typeof states)[number], data: string): boolean => {
    const carriedLength = state.anchorCarry.length
    const window = state.anchorCarry + data
    state.anchorCarry = window.slice(-state.carryChars)
    let cursor = 0
    let fired = false
    while (cursor < window.length) {
      if (!state.sawMarkerAnchor) {
        const enterIndex = window.indexOf(state.enter, cursor)
        if (enterIndex === -1) {
          return fired
        }
        state.sawMarkerAnchor = true
        state.postAnchorRecent = ''
        cursor = enterIndex + state.enter.length
        continue
      }
      const leaveIndex = window.indexOf(state.exit, cursor)
      const segmentStart = Math.max(cursor, carriedLength)
      const segment =
        leaveIndex === -1 ? window.slice(segmentStart) : window.slice(segmentStart, leaveIndex)
      const text = state.postAnchorRecent + segment
      const hit =
        typeof state.marker === 'string' ? text.includes(state.marker) : state.marker.test(text)
      fired ||= hit
      if (leaveIndex === -1) {
        if (!hit) {
          state.postAnchorRecent = text.slice(-512)
        }
        return fired
      }
      state.sawMarkerAnchor = false
      state.postAnchorRecent = ''
      cursor = leaveIndex + state.exit.length
    }
    return fired
  }
  return {
    observe(data: string) {
      if (!sawQuietAnchor && quietAnchor !== null) {
        const window = quietCarry + data
        sawQuietAnchor = window.includes(quietAnchor)
        quietCarry = window.slice(-(quietAnchor.length - 1))
      }
      let ready = false
      for (const state of states) {
        ready = scanVariant(state, data) || ready
      }
      return ready
        ? { ready: true, armQuietTimer: false }
        : { ready: false, armQuietTimer: sawQuietAnchor }
    }
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TOKENS = [
  '\x1b[32mINFO\x1b[0m log line\r\n',
  '\r\x1b[2K⠋ working…\r\n',
  '\x1b]0;agent title\x07',
  '\x1b]2;st title\x1b\\',
  '\x1b',
  '\x1b[',
  '\x1b[?',
  '\x1b[?2004h',
  '\x1b[?2004l',
  '\x1b[?1049h',
  '\x1b[?1049l',
  '\x1b[?2031h',
  '\x1b[?2031l',
  '\x1b[?2026h\x1b[2J',
  '\x1b[?2026l',
  '\x1b[?25h',
  '❯',
  '❯\u00a0',
  '╭',
  '? for shortcuts',
  '────────\x1b[0m\r\n> plan mode: on\r\n────────',
  '────────\r\n❯',
  'plain text without escapes ',
  '\n'
]

function randomChunks(rand: () => number, tokenCount: number): string[] {
  let stream = ''
  for (let i = 0; i < tokenCount; i += 1) {
    stream += TOKENS[Math.floor(rand() * TOKENS.length)]
  }
  const chunks: string[] = []
  let pos = 0
  while (pos < stream.length) {
    // Bias toward tiny 1–4 char splits to exercise every split-anchor seam.
    const size = rand() < 0.65 ? 1 + Math.floor(rand() * 4) : 5 + Math.floor(rand() * 20)
    chunks.push(stream.slice(pos, pos + size))
    pos += size
  }
  return chunks
}

const ALL_SINGLE_SIGNALS: readonly SingleSignal[] = [
  'render-cursor-after-bracketed-paste',
  'grok-composer-prompt',
  'dsh-composer-prompt',
  'claude-composer-prompt',
  'zcode-composer-prompt',
  'antigravity-composer-prompt',
  'copilot-composer-prompt',
  'render-quiet-after-bracketed-paste'
]
type SingleMarkerSignal = Exclude<SingleSignal, 'render-quiet-after-bracketed-paste'>
const GROUP_SIGNALS: readonly SingleMarkerSignal[] = ALL_SINGLE_SIGNALS.filter(
  (s): s is SingleMarkerSignal => s !== 'render-quiet-after-bracketed-paste'
)

describe('DraftPasteReadyScanner old-vs-new differential equivalence', () => {
  it('matches the pre-prefilter scanner across randomized realistic streams and chunk splits', () => {
    const rand = mulberry32(0x53428_01)
    for (let trial = 0; trial < 40; trial += 1) {
      const chunks = randomChunks(rand, 25)
      for (const signal of ALL_SINGLE_SIGNALS) {
        const legacy = createLegacySingleSignalScanner(signal)
        const current = createDraftPasteReadyScanner(signal)
        for (const chunk of chunks) {
          expect(current.observe(chunk)).toEqual(legacy.observe(chunk))
        }
      }
    }
  })

  it('matches individual legacy scanners in createDraftPasteReadyScannerGroup across random splits', () => {
    const rand = mulberry32(0x53428_02)
    for (let trial = 0; trial < 50; trial += 1) {
      const chunks = randomChunks(rand, 28)
      const legacyBySignal = new Map(
        GROUP_SIGNALS.map((signal) => [
          signal,
          { scanner: createLegacySingleSignalScanner(signal), seen: false }
        ])
      )
      const group = createDraftPasteReadyScannerGroup(GROUP_SIGNALS)
      for (const chunk of chunks) {
        group.observe(chunk)
        for (const [signal, entry] of legacyBySignal) {
          if (!entry.seen && entry.scanner.observe(chunk).ready) {
            entry.seen = true
          }
          expect(group.hasSeen(signal)).toBe(entry.seen)
        }
      }
    }
  })

  it('ignores the hint after agy Agent View list-focused footer bytes only', () => {
    // agy 1.6.1 in a 140x40 PTY: list pane focused at start, chat pane focused after alt+] and a resize, Agent View off.
    const listFocused =
      ' \x1b[94m?\x1b[m \x1b[90mall keys\x1b[39;2m · \x1b[94;22malt+]\x1b[m \x1b[90mchat\x1b[m\x1b[25X\x1b[40;50H\x1b[90m│\x1b[m \x1b[90m? for shortcuts\x1b[m'
    const chatFocused =
      ' \x1b[94m?\x1b[m \x1b[90mall keys\x1b[39;2m · \x1b[94;22malt+[\x1b[m \x1b[90mlist\x1b[m\x1b[25X\x1b[40;50H\x1b[94;1m│\x1b[m \x1b[90m? for shortcuts\x1b[m'
    const standalone = '\x1b[90m────────\x1b[m\r\n\x1b[90m? for shortcuts\r\x1b[m'
    const scan = (chunks: readonly string[]) => {
      const scanner = createDraftPasteReadyScanner('antigravity-composer-prompt')
      return chunks.some((chunk) => scanner.observe(chunk).ready)
    }
    const paste = '\x1b[?2004h'

    for (let split = 0; split <= listFocused.length; split++) {
      expect(scan([paste + listFocused.slice(0, split), listFocused.slice(split)])).toBe(false)
    }
    expect(scan([paste + chatFocused])).toBe(true)
    expect(scan([paste + standalone])).toBe(true)
    expect(scan([paste + listFocused, '\x1b[35;53H? for shortcuts'])).toBe(true)

    // A vetoed hint must stay vetoed after the 512-char carry cuts off `chat`.
    const truncated = [paste + listFocused, `\r\n${'x'.repeat(480)}`, 'x']
    expect(scan(truncated)).toBe(false)
    const group = createDraftPasteReadyScannerGroup(['antigravity-composer-prompt'])
    for (const chunk of truncated) {
      group.observe(chunk)
    }
    expect(group.hasSeen('antigravity-composer-prompt')).toBe(false)
    group.observe(standalone)
    expect(group.hasSeen('antigravity-composer-prompt')).toBe(true)
  })

  describe('bob-composer-prompt', () => {
    const POWERLEVEL10K_PROMPT = '░▒▓    ~/Workspace/orca-bob  on   bob-integration \r\n❯ '
    const BOB_COMPOSER_PREFIX = 'Build Anything, @ for context'

    it('resolves on the composer prefix without a terminal-mode anchor', () => {
      const scanner = createDraftPasteReadyScanner('bob-composer-prompt')
      expect(scanner.observe('Bob startup output without a composer')).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe(BOB_COMPOSER_PREFIX)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    // Why: Bob 2.0.5+ translates the placeholder per the user's locale.
    it('resolves on a translated composer prefix', () => {
      const scanner = createDraftPasteReadyScanner('bob-composer-prompt')
      expect(scanner.observe('❯ 何でも作成、@ でコンテキスト、/ でコマンド、$ で Skill')).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    it('does not treat a Powerlevel10k prompt as Bob readiness', () => {
      const scanner = createDraftPasteReadyScanner('bob-composer-prompt')
      expect(scanner.observe(POWERLEVEL10K_PROMPT)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })

    it('replays both committed Bob captures without generic readiness anchors', () => {
      for (const fixture of ['bob-approval-command.txt', 'bob-approval-subagent.txt']) {
        const capture = readFileSync(
          join(__dirname, '../../../../main/runtime/__fixtures__', fixture),
          'utf8'
        )
        expect(capture).toContain(BOB_COMPOSER_PREFIX)
        expect(capture).not.toContain('\x1b[?2004h')
        expect(capture).not.toContain('\x1b[?1049h')
        expect(createDraftPasteReadyScanner('bob-composer-prompt').observe(capture)).toEqual({
          ready: true,
          armQuietTimer: false
        })
      }
    })

    it('detects the composer prefix split across PTY chunks', () => {
      for (let split = 1; split < BOB_COMPOSER_PREFIX.length; split += 1) {
        const scanner = createDraftPasteReadyScanner('bob-composer-prompt')
        expect(scanner.observe(BOB_COMPOSER_PREFIX.slice(0, split))).toEqual({
          ready: false,
          armQuietTimer: false
        })
        expect(scanner.observe(BOB_COMPOSER_PREFIX.slice(split))).toEqual({
          ready: true,
          armQuietTimer: false
        })
      }
    })
  })
})
