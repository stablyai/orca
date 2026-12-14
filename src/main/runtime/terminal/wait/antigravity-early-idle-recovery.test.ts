import { describe, expect, it } from 'vitest'
import {
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_BRACKETED_PASTE_START,
  isHeldAgentPromptDraft
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { waitForWorkerStartComposer } from './launched-agent-composer-readiness'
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

describe('Antigravity full-screen composer readiness (#67170)', () => {
  it('dispatches once to an idle full-screen Antigravity composer while keeping startup and input holds', async () => {
    const runtime = new OrcaRuntimeService()
    const ptyId = 'pty-agy-full-screen'
    const writes: string[] = []
    const prompt = 'Read the test brief.'
    let seq = 1
    const fullScreenReady = COMPOSER_MOUNT_CHUNK.replace(
      '\x1b[?1049l\r\x1b[J',
      '\x1b[?1049h\x1b[H\x1b[2J'
    )
      .replace('Antigravity CLI 1.5.29', 'Antigravity CLI 1.5.30')
      .replace(
        'Auto mode: edits & safe commands auto-approved',
        'Accept-edits mode: file edits auto-approved'
      )
    const fullScreenWithStatus = fullScreenReady.replace('? for shortcuts', '0% context')
    runtime.setPtyController({
      write: (_id, data) => {
        writes.push(data)
        if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
          queueMicrotask(() => {
            runtime.onPtyData(
              ptyId,
              `\x1b[H\x1b[2J${RULE}\r\n> ${prompt}\r\n${RULE}\r\n? for shortcuts\r\x1b[2A\x1b[22C`,
              ++seq
            )
          })
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 35 })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
    const internals = runtime as unknown as {
      registerPty: (id: string, worktreeId: string) => void
      issuePtyHandle: (pty: RuntimePtyWorktreeRecord) => string
      ptysById: Map<string, RuntimePtyWorktreeRecord>
      headlessTerminals: Map<string, { writeChain: Promise<void> }>
    }
    internals.registerPty(ptyId, 'wt-agy-full-screen')
    const pty = internals.ptysById.get(ptyId)!
    pty.launchCommandAgent = 'antigravity'
    const handle = internals.issuePtyHandle(pty)
    const paint = async (frame: string): Promise<void> => {
      runtime.onPtyData(ptyId, frame, ++seq)
      runtime.onPtyData(ptyId, OSC_7501_IDLE, ++seq)
      await internals.headlessTerminals.get(ptyId)!.writeChain
    }
    const wait = () => waitForWorkerStartComposer(runtime, handle, 'antigravity', 100)
    try {
      const overlay = '\x1b[?1049h\x1b[H\x1b[2J'
      for (const frame of [
        `${overlay}Antigravity CLI 1.5.30\r\nStarting...`,
        SIGNING_IN_ALT_SPLASH,
        `${overlay}Select login method\r\n> 1. Google\r\n2. API key\r\n↑/↓ navigate, enter select`,
        fullScreenReady.replace('? for shortcuts', 'esc to cancel'),
        fullScreenWithStatus.replace(RULE, `⣷ Working...\r\n${RULE}`),
        `${overlay}${RULE}\r\nRun this command?\r\n> 1. Yes, run command\r\n2. No, cancel\r\n↑/↓ navigate, enter select`,
        fullScreenReady.replace(/> Accept-edits[^\r]*/, '> My unsent draft')
      ]) {
        await paint(frame)
        const satisfied = await wait().then(
          (result) => result.satisfied,
          (error: unknown) => {
            if (error instanceof Error && error.message === 'timeout') {
              return false
            }
            throw error
          }
        )
        expect(satisfied, frame).toBe(false)
      }
      expect(writes).toEqual([])

      await paint(fullScreenReady)
      expect((await wait()).satisfied).toBe(true)
      await paint(fullScreenWithStatus)
      expect((await wait()).satisfied).toBe(true)
      const sent = await runtime.sendTerminalAgentPrompt(handle, prompt, {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-agy-full-screen',
        withholdSubmitOnDialog: true
      })
      expect(writes).toEqual([
        `${AGENT_PROMPT_BRACKETED_PASTE_START}${prompt}${AGENT_PROMPT_BRACKETED_PASTE_END}`,
        '\r'
      ])
      expect(sent.prompt?.submit).toMatchObject({ enteredAt: expect.any(Number) })
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })
})

describe('Antigravity full-screen first-paste submission', () => {
  it.each([
    { name: 'dropped paste', echoMs: null, userEdited: false, submits: false },
    {
      name: 'dropped paste with an SGR 90 placeholder',
      echoMs: null,
      userEdited: false,
      submits: false,
      brightBlack: true
    },
    { name: 'slow echo', echoMs: 700, userEdited: false, submits: true },
    { name: 'late echo', echoMs: 2200, userEdited: false, submits: false },
    { name: 'user typing while echo is pending', echoMs: 700, userEdited: true, submits: false }
  ])('$name', async ({ echoMs, userEdited, submits, brightBlack }) => {
    const runtime = new OrcaRuntimeService()
    const ptyId = 'pty-agy-full-screen-submit'
    const prompt = 'Read the test brief.'
    const paste = `${AGENT_PROMPT_BRACKETED_PASTE_START}${prompt}${AGENT_PROMPT_BRACKETED_PASTE_END}`
    const writes: string[] = []
    const submittedDrafts: { text: string; afterEcho: boolean }[] = []
    const fullScreen = COMPOSER_MOUNT_CHUNK.replace(
      '\x1b[?1049l\r\x1b[J',
      '\x1b[?1049h\x1b[H\x1b[2J'
    )
      .replace(
        /> Auto mode:[^\r]+/,
        brightBlack
          ? '> \x1b[90mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)\x1b[39m'
          : '>\x1b[2m Accept-edits mode: file edits auto-approved (shift+tab to cycle)\x1b[22m'
      )
      .replace('? for shortcuts', '0% context')
      .replace('1.5.29', '1.5.30')
    let seq = 1
    let acceptedDraft = ''
    let echoed = false
    let echo: Promise<void> | undefined
    runtime.setPtyController({
      write: (_id, bytes) => {
        writes.push(bytes)
        if (bytes === paste) {
          if (echoMs !== null) {
            acceptedDraft += prompt
          }
          if (writes.length === 1) {
            queueMicrotask(() => runtime.onPtyData(ptyId, HEADER_CURSOR_UP_REDRAW, ++seq))
            if (echoMs !== null) {
              echo = new Promise((resolve) =>
                setTimeout(() => {
                  if (userEdited) {
                    const userDraft = ' My draft'
                    runtime.terminalRunFacts.recordInput(ptyId, 'driving', userDraft)
                    acceptedDraft += userDraft
                  }
                  runtime.onPtyData(
                    ptyId,
                    `\x1b[H\x1b[2J${RULE}\r\n> ${acceptedDraft}\r\n${RULE}\r\n0% context\r\x1b[2A\x1b[${acceptedDraft.length + 2}C`,
                    ++seq
                  )
                  echoed = true
                  resolve()
                }, echoMs)
              )
            }
          }
        } else if (bytes === '\r') {
          submittedDrafts.push({ text: acceptedDraft, afterEcho: echoed })
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 35 })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
    const internals = runtime as unknown as {
      registerPty: (id: string, worktreeId: string) => void
      issuePtyHandle: (pty: RuntimePtyWorktreeRecord) => string
      ptysById: Map<string, RuntimePtyWorktreeRecord>
      headlessTerminals: Map<string, { writeChain: Promise<void> }>
    }
    internals.registerPty(ptyId, 'wt-agy-full-screen-submit')
    const pty = internals.ptysById.get(ptyId)!
    pty.launchCommandAgent = 'antigravity'
    const handle = internals.issuePtyHandle(pty)
    try {
      runtime.onPtyData(ptyId, fullScreen, ++seq)
      await internals.headlessTerminals.get(ptyId)!.writeChain
      expect(
        (await waitForWorkerStartComposer(runtime, handle, 'antigravity', 100)).satisfied
      ).toBe(true)
      const result = await runtime
        .sendTerminalAgentPrompt(handle, prompt, {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 0,
          requestId: 'req-agy-full-screen-submit',
          withholdSubmitOnDialog: true
        })
        .then(
          (sent) => {
            const submit = sent.prompt?.submit
            return submit && 'enteredAt' in submit ? 'submitted' : submit?.withheldFor
          },
          (error: unknown) => String(error)
        )
      await echo
      expect({ writes, submittedDrafts, result }).toEqual({
        writes: submits ? [paste, '\r'] : [paste],
        submittedDrafts: submits ? [{ text: prompt, afterEcho: true }] : [],
        result: submits
          ? 'submitted'
          : userEdited
            ? 'terminal-input'
            : 'Error: agent_prompt_paste_unconfirmed'
      })
      expect(acceptedDraft).toBe(echoMs === null ? '' : userEdited ? `${prompt} My draft` : prompt)
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })
})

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
