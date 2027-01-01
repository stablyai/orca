import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'

const CTRL_ENTER = '\x1b[13;5u'

afterEach(() => {
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** A Claude pane whose own config folder moves submit from Enter to Ctrl+Enter. */
async function claudePane(
  state: 'done' | 'blocked',
  ended: Pick<AgentStatusIpcPayload, 'providerSessionOnly' | 'agentEnded'> = {},
  presence: 'live' | 'unverifiable' | 'exited' = 'live'
) {
  const configDir = mkdtempSync(join(tmpdir(), 'orca-claude-config-'))
  temporaryDirectories.push(configDir)
  const bindings = { enter: 'chat:newline', 'ctrl+enter': 'chat:submit' }
  writeFileSync(
    join(configDir, 'keybindings.json'),
    JSON.stringify({ bindings: [{ context: 'Chat', bindings }] })
  )
  const { runtime, write } = await createRuntime(null, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    checkHookAgentPresence: async () => presence,
    getAgentStatusSnapshotForPane: () => [
      {
        paneKey: PANE_KEY,
        agentType: 'claude',
        connectionId: null,
        prompt: '',
        state,
        ...ended,
        receivedAt: 1,
        stateStartedAt: 1,
        providerSession: {
          key: 'session_id',
          id: 'session-1',
          transcriptPath: join(configDir, 'projects', 'work', 'session-1.jsonl')
        }
      }
    ]
  })
  return { runtime, writes: () => write.mock.calls.map((call: unknown[]) => call[1]) }
}

it("submits with the key bound in the pane's own Claude config folder", async () => {
  const { runtime, writes } = await claudePane('done')
  const sent = await runtime.parts.input.sendTerminal(
    TERMINAL_HANDLE,
    { text: 'hello', enter: true },
    { inputKind: 'driving' }
  )
  expect(sent.bytesWritten).toBe(12)
  expect(writes()).toEqual(['hello', CTRL_ENTER])

  await runtime.parts.input.sendTerminalAgentPrompt(TERMINAL_HANDLE, 'again', {
    inputKind: 'driving',
    composerReady: true,
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId: 'request-1'
  })
  expect(writes()).toHaveLength(4)
  expect(writes().at(-1)).toBe(CTRL_ENTER)
  expect(await runtime.parts.input.readTerminalSubmitInput(PTY_ID)).toBe(CTRL_ENTER)
})

it('answers a dialog with Enter, which the prompt binding does not reach', async () => {
  const { runtime, writes } = await claudePane('blocked')
  await runtime.parts.input.sendTerminal(
    TERMINAL_HANDLE,
    { text: '1', enter: true },
    { inputKind: 'driving' }
  )
  expect(writes()).toEqual(['1', '\r'])
})

it.each([
  ['reported its end', { providerSessionOnly: true, agentEnded: true }, 'live'],
  ['was killed', {}, 'exited'],
  ['can no longer be verified', {}, 'unverifiable']
] as const)('runs a shell command with Enter after Claude %s', async (_how, ended, presence) => {
  const { runtime, writes } = await claudePane('done', ended, presence)
  await runtime.parts.input.sendTerminal(
    TERMINAL_HANDLE,
    { text: 'npm test', enter: true },
    { inputKind: 'driving' }
  )
  expect(writes()).toEqual(['npm test', '\r'])
})

it('pastes a long block of commands into an idle macOS shell, which drops typed lines past 1 KiB', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const { runtime, write } = await createRuntime(null, {
    launchAgent: null,
    foregroundObservation: { foregroundKind: 'shell', processName: 'zsh' },
    getAgentStatusSnapshotForPane: () => []
  })
  const block = Array.from({ length: 30 }, (_, i) => `export SHOP_${i}=${'v'.repeat(30)}`)
  const send = async (lines: string[]) => {
    write.mockClear()
    await runtime.parts.input.sendTerminal(
      TERMINAL_HANDLE,
      { text: lines.join('\n'), enter: true },
      { inputKind: 'driving' }
    )
    return write.mock.calls.map((call: unknown[]) => call[1])
  }

  runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;zsh\x07% \x1b[?2004h', 2)
  expect(await send(block)).toEqual([`\x1b[200~${block.join('\r')}\x1b[201~`, '\r'])
  expect(await send(block.slice(0, 5))).toEqual([block.slice(0, 5).join('\n'), '\r'])
  const framed = `\x1b[200~${block.join('\n')}\x1b[201~`
  expect(await send([framed])).toEqual([framed, '\r'])
  const withKey = ['\x15', ...block]
  expect(await send(withKey)).toEqual([withKey.join('\n'), '\r'])

  runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b[?2004l', 3)
  expect(await send(block)).toEqual([block.join('\n'), '\r'])
})

it('keeps the interrupt behind the text for a hand-started Codex, which would quit and leave the text to its shell', async () => {
  const { runtime, write } = await createRuntime(null, {
    launchAgent: null,
    foregroundProcess: 'node',
    confirmForegroundProcess: async () => 'codex'
  })
  expect(runtime.parts.agents.getPtyAgent(PTY_ID)).toBeNull()
  await runtime.parts.input.sendTerminal(
    TERMINAL_HANDLE,
    { text: 'fix the tests', enter: true, interrupt: true },
    { inputKind: 'driving' }
  )
  expect(write.mock.calls.map((call: unknown[]) => call[1])).toEqual(['fix the tests', '\r\x03'])
})

it('keeps the interrupt behind the text when dropped output may have hidden an agent in a remote shell', async () => {
  const { runtime, write } = await createRuntime(null, {
    launchAgent: null,
    foregroundProcess: 'kubectl',
    confirmForegroundProcess: async () => 'kubectl'
  })
  runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b[?2004hcodex', 2)
  runtime.parts.ingestion.notePtyDataGap(PTY_ID, 5000)
  runtime.parts.ingestion.onPtyData(PTY_ID, 'more output', 3)
  await runtime.parts.input.sendTerminal(
    TERMINAL_HANDLE,
    { text: 'fix the tests', enter: true, interrupt: true },
    { inputKind: 'driving' }
  )
  expect(write.mock.calls.map((call: unknown[]) => call[1])).toEqual(['fix the tests', '\r\x03'])
})

it('pastes a long block into the macOS shell an interrupt brought back, which would run only part of it', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const foreground: { foregroundKind: 'shell' | 'non-shell'; processName: string } = {
    foregroundKind: 'non-shell',
    processName: 'python3'
  }
  const { runtime, write } = await createRuntime(null, {
    launchAgent: null,
    confirmForegroundProcess: async () => foreground.processName,
    foregroundObservation: foreground,
    getAgentStatusSnapshotForPane: () => []
  })
  runtime.parts.ingestion.onPtyData(PTY_ID, '% python3 -m http.server\r\n\x1b[?2004l', 2)
  write.mockImplementationOnce(() => {
    Object.assign(foreground, { foregroundKind: 'shell', processName: 'zsh' })
    runtime.parts.ingestion.onPtyData(PTY_ID, '^C\r\n% \x1b[?2004h', 3)
    return true
  })
  const block = Array.from({ length: 60 }, (_, i) => `export SHOP_${i}=${'v'.repeat(30)}`)
  const sent = await runtime.parts.input.sendTerminal(
    TERMINAL_HANDLE,
    { text: block.join('\n'), enter: true, interrupt: true },
    { inputKind: 'driving' }
  )
  const writes = write.mock.calls.map((call: unknown[]) => String(call[1]))
  expect(writes[0]).toBe('\x03')
  expect(writes.slice(1).join('')).toBe(`\x1b[200~${block.join('\r')}\x1b[201~\r`)
  expect(sent.bytesWritten).toBe(Buffer.byteLength(writes.join('')))
})
