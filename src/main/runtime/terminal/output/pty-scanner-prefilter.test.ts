import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { CODEX_CAPACITY_MESSAGE } from '../../../../shared/agent-status/output/codex-native-notice'
import {
  createWaitBlockedCheckState,
  matchWaitBlockedKeyword
} from '../wait/wait-blocked-check-state'

// Its fixture registers terminals before any layout binds them, which only the window-owned path allows.
vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

const grid = { cols: 80, rows: 24 }

function createRuntime(deps?: ConstructorParameters<typeof OrcaRuntimeService>[2]) {
  const runtime = new OrcaRuntimeService(null, undefined, deps)
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid
  })
  return runtime
}

const LEGACY_WAIT_BLOCKED_PATTERN =
  /press enter|press t to trust|do you trust|trust this|trusted workspace|permission required|requires permission|allow once|allow always|update available|choose working directory|codex just got an upgrade|hooks need review/

/** Exact pre-optimization lowercasing carry matcher copied as a differential oracle. */
function createLegacyWaitBlockedKeywordMatcher() {
  let carry = ''
  return (appendedText: string): boolean => {
    const window = `${carry}${appendedText}`.toLowerCase()
    const hit = LEGACY_WAIT_BLOCKED_PATTERN.test(window)
    carry = window.slice(-31)
    return hit
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WAIT_TOKENS = [
  'INFO step 42 processed items in 12ms\r\n',
  'Press Enter to confirm\r\n',
  'PRESS T TO TRUST this folder\r\n',
  'Do YoU TrUsT the files in this directory?\r\n',
  'Trust This workspace?\r\n',
  'Trusted Workspace check\r\n',
  'PERMISSION REQUIRED to run tool\r\n',
  'Requires Permission\r\n',
  'Allow Once / Allow Always\r\n',
  'Update Available\r\n',
  'Choose Working Directory\r\n',
  'Codex Just Got An Upgrade\r\n',
  'Hooks Need Review\r\n',
  'ordinary output without keywords\n',
  'x'.repeat(45)
]

describe('wait-blocked keyword scan and coalesced frame splitting', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('matches legacy toLowerCase() wait-blocked keyword scan across randomized mixed-case splits', () => {
    const rand = mulberry32(0x53428_30)
    for (let trial = 0; trial < 120; trial += 1) {
      let stream = ''
      for (let i = 0; i < 12; i += 1) {
        stream += WAIT_TOKENS[Math.floor(rand() * WAIT_TOKENS.length)]
      }
      const legacy = createLegacyWaitBlockedKeywordMatcher()
      const state = createWaitBlockedCheckState()
      let pos = 0
      while (pos < stream.length) {
        const size = rand() < 0.5 ? 1 + Math.floor(rand() * 8) : 9 + Math.floor(rand() * 55)
        const chunk = stream.slice(pos, pos + size)
        pos += size
        expect(matchWaitBlockedKeyword(state, chunk)).toBe(legacy(chunk))
      }
    }
  })

  it('observes a Codex capacity notice painted and replaced inside one coalesced PTY chunk', async () => {
    const ptyId = 'pty-codex-coalesced'
    const payloads: { agentType?: string; state: string; lastAssistantMessage?: string }[] = []
    const runtime = createRuntime({
      onTerminalAgentStatus: (event) => {
        payloads.push({
          agentType: event.payload.agentType,
          state: event.payload.state,
          lastAssistantMessage: event.payload.lastAssistantMessage
        })
      }
    })
    try {
      runtime.registerPty(ptyId, 'repo::/wt', null, {
        tabId: 'tab_codex',
        leafId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        incarnationId: 'inc-codex',
        terminalHandle: 'term_codex',
        agentLaunchAuthority: { launchToken: 'tok-codex', launchAgent: 'codex' }
      })
      const noticeFrame = `\x1b[?2026h\x1b[2J\x1b[H■ ${CODEX_CAPACITY_MESSAGE}\r\n› \x1b[?2026l`
      const replacementFrame = '\x1b[?2026h\x1b[2J\x1b[Hready for next prompt\r\n› \x1b[?2026l'
      runtime.onPtyData(ptyId, `${noticeFrame}${replacementFrame}`, 1)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)

      expect(payloads).toEqual([
        {
          agentType: 'codex',
          state: 'done',
          lastAssistantMessage: CODEX_CAPACITY_MESSAGE
        }
      ])
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('bypasses the 50ms wait-blocked throttle for mixed-case keywords split across the 31-char seam', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    const runtime = createRuntime()
    const ptyId = 'pty-wait-seam'
    const handle = 'term_wait_seam'
    try {
      runtime.registerPty(ptyId, 'repo::/wt', null, {
        tabId: 'tab_wait_seam',
        leafId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        terminalHandle: handle
      })
      runtime.onPtyData(ptyId, 'initializing output\r\n', 1_000)
      vi.setSystemTime(1_010)
      runtime.onPtyData(ptyId, `${'x'.repeat(40)}Do Yo`, 1_010)
      vi.setSystemTime(1_020)
      runtime.onPtyData(ptyId, 'u TrUsT the files in this folder?\r\n', 1_020)

      vi.setSystemTime(1_045)
      const wait = await runtime.getTerminalInteractiveWait(handle)
      expect(wait).toMatchObject({ source: 'prompt-text', since: 1_020 })
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })
})
