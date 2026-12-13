import { describe, expect, it } from 'vitest'
import {
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_BRACKETED_PASTE_START,
  isHeldAgentPromptDraft
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { evaluateTuiIdle } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const RULE = '─'.repeat(80)
const SIGNING_IN_ALT_SPLASH =
  '\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[H\x1b[2J\r\n' +
  ' Welcome to the Antigravity CLI. You are currently not signed in.\r\n\r\n ⣷  Signing in...'
const RETURNING_SIGNING_IN_ALT_SPLASH =
  '\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[H\x1b[2J\r\n' +
  ' Welcome back! You are currently not signed in.\r\n\r\n ⣷  Signing in...'
const OSC_7501_AUTH_BLOCK =
  '\x1b]7501;state=blocked:kind=auth:app=antigravity:msg=U2lnbiBpbiByZXF1aXJlZA==\x07'
const OSC_7501_IDLE = '\x1b]7501;state=idle:app=antigravity\x07'
const COMPOSER_MOUNT_CHUNK =
  `\x1b[?1049l\r\x1b[J\r\n` +
  `      ▄▀▀▄        Antigravity CLI 1.5.29\r\n` +
  `     ▀▀▀▀▀▀       user@example.com\r\n` +
  `    ▀▀▀▀▀▀▀▀      Gemini 4 Hydrogen (Low)\r\n` +
  `   ▄▀▀    ▀▀▄     ~/repo\r\n` +
  `  ▄▀▀      ▀▀▄\r\n\r\n` +
  `${RULE}\r\n` +
  `> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\r\n` +
  `${RULE}\r\n` +
  `? for shortcuts\r\x1b[2A\x1b[2C\x1b[?25h`
const HEADER_CURSOR_UP_REDRAW =
  '\x1b[?25l\x1b[6A\x1b[36C (Google AI Ultra)\n\n\n\n\n\n\x1b[54D\x1b[?25h'

describe('Antigravity early OSC 7501 idle and dropped-paste recovery (#63212)', () => {
  it('holds tui-idle when OSC 7501 state=idle arrives during alt-screen Signing in... after spinner CR redraws, across caught-up, lagging, and tail-only paths', async () => {
    const runtime = new OrcaRuntimeService()
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async (id) => (id === 'pty-unknown-alt-63212' ? 'customtui' : 'agy'),
      getSize: () => ({ cols: 120, rows: 35 })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
    const internals = runtime as unknown as {
      registerPty: (ptyId: string, worktreeId: string) => void
      ptysById: Map<string, RuntimePtyWorktreeRecord>
      headlessTerminals: Map<string, { writeChain: Promise<void> }>
      providerSnapshotPreferredPtys: Set<string>
      tuiIdleEvidenceSource: TuiIdleEvidenceSource
    }
    const ptyId = 'pty-agy-63212'
    internals.registerPty(ptyId, 'wt-63212')
    const pty = internals.ptysById.get(ptyId)!
    pty.launchCommandAgent = 'antigravity'

    const evaluateNow = () => {
      const lines = [...pty.tailBuffer.toArray(), pty.tailPartialLine].join('\n')
      return evaluateTuiIdle(ptyTuiIdleEvidence(internals.tuiIdleEvidenceSource, pty, () => lines))
    }

    try {
      let seq = 1
      runtime.onPtyData(ptyId, SIGNING_IN_ALT_SPLASH, ++seq)
      runtime.onPtyData(ptyId, OSC_7501_AUTH_BLOCK, ++seq)
      // Real agy spinner frame: `\r ⣯ ` wipes `Signing in...` from tailPartialLine.
      runtime.onPtyData(ptyId, '\r ⣯ ', ++seq)
      runtime.onPtyData(ptyId, OSC_7501_IDLE, ++seq)

      // 1. Lagging headless screen (writeChain not yet drained): must still hold.
      expect(evaluateNow()).toEqual({ kind: 'pending', quietForeground: 'closed' })

      // 2. Caught-up headless screen (still on alt-screen): must hold.
      await internals.headlessTerminals.get(ptyId)!.writeChain
      expect(evaluateNow()).toEqual({ kind: 'pending', quietForeground: 'closed' })

      // 3. No ruled screen (providerSnapshotPreferredPtys / remote host): tail must still hold.
      internals.providerSnapshotPreferredPtys.add(ptyId)
      expect(evaluateNow()).toEqual({ kind: 'pending', quietForeground: 'closed' })

      // Once agy exits alt-screen and mounts its composer, even after cursor-up header redraws truncate rules from tail, readiness settles.
      runtime.onPtyData(ptyId, COMPOSER_MOUNT_CHUNK, ++seq)
      runtime.onPtyData(ptyId, HEADER_CURSOR_UP_REDRAW, ++seq)
      expect(evaluateNow()).toEqual({ kind: 'ready-strong' })

      internals.providerSnapshotPreferredPtys.delete(ptyId)
      await internals.headlessTerminals.get(ptyId)!.writeChain
      expect(evaluateNow()).toEqual({ kind: 'ready-strong' })

      // Returning-user splash ("Welcome back! You are currently not signed in.") must also hold after spinner CR ticks.
      const returningPtyId = 'pty-agy-63212-returning'
      internals.registerPty(returningPtyId, 'wt-63212')
      const returningPty = internals.ptysById.get(returningPtyId)!
      returningPty.launchCommandAgent = 'antigravity'
      internals.providerSnapshotPreferredPtys.add(returningPtyId)
      runtime.onPtyData(returningPtyId, RETURNING_SIGNING_IN_ALT_SPLASH, ++seq)
      runtime.onPtyData(returningPtyId, OSC_7501_AUTH_BLOCK, ++seq)
      runtime.onPtyData(returningPtyId, '\r ⣯ ', ++seq)
      runtime.onPtyData(returningPtyId, OSC_7501_IDLE, ++seq)
      const evalReturning = () => {
        const lines = [...returningPty.tailBuffer.toArray(), returningPty.tailPartialLine].join(
          '\n'
        )
        return evaluateTuiIdle(
          ptyTuiIdleEvidence(internals.tuiIdleEvidenceSource, returningPty, () => lines)
        )
      }
      expect(evalReturning()).toEqual({ kind: 'pending', quietForeground: 'closed' })
      runtime.onPtyData(returningPtyId, COMPOSER_MOUNT_CHUNK, ++seq)
      expect(evalReturning()).toEqual({ kind: 'ready-strong' })
      await runtime.onPtyExit(returningPtyId, 0)

      // An unidentified alt-screen TUI (agent === null) must never be vetoed by Antigravity's alt-screen signing-in hold.
      const unknownPtyId = 'pty-unknown-alt-63212'
      internals.registerPty(unknownPtyId, 'wt-63212')
      const unknownPty = internals.ptysById.get(unknownPtyId)!
      runtime.onPtyData(unknownPtyId, '\x1b[?1049h\x1b[H\x1b[2JCustom TUI ready\r\n', ++seq)
      runtime.onPtyData(unknownPtyId, '\x1b]7501;state=idle:app=customtui\x07', ++seq)
      await internals.headlessTerminals.get(unknownPtyId)!.writeChain
      const unknownEvidence = ptyTuiIdleEvidence(internals.tuiIdleEvidenceSource, unknownPty, () =>
        [...unknownPty.tailBuffer.toArray(), unknownPty.tailPartialLine].join('\n')
      )
      expect(unknownEvidence.agent).toBeNull()
      expect(unknownEvidence.readProgramSigningIn?.()).toBe(false)
      await runtime.onPtyExit(unknownPtyId, 0)
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('re-pastes a dropped Antigravity worker brief once when its composer is confirmed empty, and recognizes collapsed paste chips', async () => {
    const twentyFiveLines = Array.from({ length: 25 }, (_, i) => `line ${i + 1}`).join('\n')
    expect(isHeldAgentPromptDraft('[Pasted text #1 +25 lines]', twentyFiveLines, 0)).toBe(true)
    expect(isHeldAgentPromptDraft('[Pasted text #2 +25 lines]', `${twentyFiveLines}\n`, 0)).toBe(
      true
    )
    expect(isHeldAgentPromptDraft('[Pasted text #1 +10 lines]', twentyFiveLines, 0)).toBe(false)
    expect(isHeldAgentPromptDraft('[Pasted text #1 1500 chars]', 'x'.repeat(1500), 0)).toBe(true)
    expect(isHeldAgentPromptDraft('[Pasted text #1 900 chars]', 'x'.repeat(1500), 0)).toBe(false)

    const runtime = new OrcaRuntimeService()
    const writes: string[] = []
    let pasteWrites = 0
    let seq = 1
    runtime.setPtyController({
      write: (_ptyId: string, data: string) => {
        writes.push(data)
        if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
          pasteWrites += 1
          // Drop the first paste; echo the brief on the second paste.
          if (pasteWrites === 2) {
            queueMicrotask(() => {
              runtime.onPtyData(
                'pty-agy-repaste',
                `\x1b[2J\x1b[H${RULE}\r\n> [Pasted text #1 +25 lines]\r\n${RULE}\r\n? for shortcuts\x1b[2A\x1b[30C`,
                ++seq
              )
            })
          }
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 35 })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
    const internals = runtime as unknown as {
      registerPty: (ptyId: string, worktreeId: string) => void
      issuePtyHandle: (pty: RuntimePtyWorktreeRecord) => string
      ptysById: Map<string, RuntimePtyWorktreeRecord>
      headlessTerminals: Map<string, { writeChain: Promise<void> }>
    }
    internals.registerPty('pty-agy-repaste', 'wt-63212')
    const pty = internals.ptysById.get('pty-agy-repaste')!
    // Match `orca terminal create --command "agy ..."` (no launchAgent, only launchCommandAgent).
    pty.launchCommandAgent = 'antigravity'
    const handle = internals.issuePtyHandle(pty)
    let slowTimer: NodeJS.Timeout | undefined
    try {
      runtime.onPtyData('pty-agy-repaste', COMPOSER_MOUNT_CHUNK, ++seq)
      await internals.headlessTerminals.get('pty-agy-repaste')!.writeChain
      const sent = await runtime.sendTerminalAgentPrompt(handle, 'Carry out task.', {
        inputKind: 'orchestration',
        leadLine: 'Handle this assigned task.',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-agy-repaste',
        withholdSubmitOnDialog: true
      })
      const expectedPaste = `${AGENT_PROMPT_BRACKETED_PASTE_START}Carry out task.${AGENT_PROMPT_BRACKETED_PASTE_END}`
      expect(writes).toEqual([expectedPaste, expectedPaste, '\r'])
      expect(sent.prompt?.submit).toMatchObject({ enteredAt: expect.any(Number) })

      // Slow paste echo arriving after unrelated post-mount output must NOT trigger a double-paste.
      writes.length = 0
      pasteWrites = 0
      runtime.setPtyController({
        write: (_ptyId: string, data: string) => {
          writes.push(data)
          if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
            pasteWrites += 1
            // Unrelated redraw arrives right away while the composer is still empty; the paste echoes at 700ms.
            queueMicrotask(() => {
              runtime.onPtyData('pty-agy-repaste', HEADER_CURSOR_UP_REDRAW, ++seq)
            })
            slowTimer = setTimeout(() => {
              runtime.onPtyData(
                'pty-agy-repaste',
                `\x1b[2J\x1b[H${RULE}\r\n> Carry out task.\r\n${RULE}\r\n? for shortcuts\x1b[2A\x1b[19C`,
                ++seq
              )
            }, 700)
          }
          return true
        },
        kill: () => true,
        getForegroundProcess: async () => 'agy',
        getSize: () => ({ cols: 120, rows: 35 })
      })
      runtime.onPtyData('pty-agy-repaste', COMPOSER_MOUNT_CHUNK, ++seq)
      await internals.headlessTerminals.get('pty-agy-repaste')!.writeChain
      const slowSent = await runtime.sendTerminalAgentPrompt(handle, 'Carry out task.', {
        inputKind: 'orchestration',
        leadLine: 'Handle this assigned task.',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-agy-slow-echo',
        withholdSubmitOnDialog: true
      })
      expect(writes).toEqual([expectedPaste, '\r'])
      expect(slowSent.prompt?.submit).toMatchObject({ enteredAt: expect.any(Number) })
    } finally {
      if (slowTimer) {
        clearTimeout(slowTimer)
      }
      await runtime.onPtyExit('pty-agy-repaste', 0)
    }
  })
})
