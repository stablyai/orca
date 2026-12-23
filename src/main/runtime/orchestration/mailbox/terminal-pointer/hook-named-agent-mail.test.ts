import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { agentHookRuntimeDeps } from '../../../../agent-hooks/runtime/agent-hook-runtime-deps'
import {
  buildBody,
  postHookEvent,
  RUNNING_SHELL
} from '../../../../agent-hooks/server/testing/server.test-fixtures'
import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import { createLocalHookRootEvidenceReader } from '../../../../../shared/agent-hook-listener/presence/hook-process-root-evidence-reader'
import type * as ProcessRowReads from '../../../../../shared/agent-hook-listener/presence/tmux-host-attachment-probe'
import type { ProcessTableRow } from '../../../../../shared/process-observation/tables/process-table-snapshot'
import type { probeAgentProcessPresence } from '../../../../../shared/agent-status/process/agent-process-presence-probe'
import {
  AgentStatusObservedPaneIdentities,
  recordObservedAgentStatusPaneIdentity
} from '../../../terminal/identity/agent-status-observed-pane-identity'
import { sendDeliveryHoldWarning } from '../../../rpc/methods/orchestration/messaging/send-delivery-hold'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))
vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const probe = vi.hoisted(() => vi.fn<typeof probeAgentProcessPresence>())
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: probe
}))
const rowReads = vi.hoisted(() => ({
  readSelectedRows: vi.fn<typeof ProcessRowReads.readSelectedRows>(),
  readTerminalRows: vi.fn<typeof ProcessRowReads.readTerminalRows>()
}))
vi.mock(
  '../../../../../shared/agent-hook-listener/presence/tmux-host-attachment-probe',
  async (importOriginal) => ({ ...(await importOriginal<typeof ProcessRowReads>()), ...rowReads })
)

const TURN_ENDED_OVER_SHELL = { hook_event_name: 'Stop', background_tasks: [RUNNING_SHELL] }
const TOOL_RUNNING = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }
const RULE = '─'.repeat(60)
const AGENT_PID = 4001

function screen(title: string, rows: readonly string[], cursor = ''): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[15;1H${rows.join('\r\n')}${cursor}`
}
const composer = (glyph: string): string =>
  screen('\u2810 Watch the build', [RULE, `${glyph} `, RULE], '\x1b[16;3H')
const CLAUDE_COMPOSER = composer('❯')
const AGY_DIALOG = screen('\u2810 Watch the build', [
  'Requesting permission for:',
  '   rm -rf build',
  'Run this command?',
  '> 1. Yes, run command',
  '  2. No, cancel',
  '  ↑/↓ Navigate · tab Amend',
  'esc to cancel'
])

/** The pane's terminal is ttys001; the agent runs under `host` on a pty of its own, ttys002. */
function processTable(
  host: string,
  inFront: string,
  detached = inFront !== host
): ProcessTableRow[] {
  const frontPid = inFront === host ? 200 : inFront === 'zsh' ? 100 : 300
  const onPane = { tty: 'ttys001', tpgid: frontPid, stat: 'S+' }
  const onOwn = { tty: 'ttys002', tpgid: AGENT_PID, stat: 'Ss+' }
  return [
    { pid: 100, ppid: 1, pgid: 100, command: '-zsh', ...onPane },
    { pid: 200, ppid: 100, pgid: 200, command: host, ...onPane },
    { pid: 300, ppid: 100, pgid: 300, command: inFront, ...onPane },
    // A detached host leaves the agent under launchd.
    { pid: 201, ppid: detached ? 1 : 200, pgid: 201, command: host, ...onOwn },
    { pid: AGENT_PID, ppid: 201, pgid: AGENT_PID, command: 'claude', ...onOwn }
  ]
}

let server: AgentHookServer
let host: string
let foreground: string
let detached: boolean | undefined
const listProcesses = vi.fn()
const processReads = [probe, rowReads.readSelectedRows, rowReads.readTerminalRows, listProcesses]

beforeEach(async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-hook-named-agent-'))
  temporaryDirectories.push(userDataPath)
  host = 'sudo'
  foreground = 'sudo'
  detached = undefined
  probe.mockResolvedValue('live')
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath })
  rowReads.readSelectedRows.mockImplementation(async (pids) =>
    processTable(host, foreground, detached).filter((row) => pids.includes(row.pid))
  )
  rowReads.readTerminalRows.mockImplementation(async (tty) =>
    processTable(host, foreground, detached).filter((row) => row.tty === tty)
  )
  listProcesses.mockResolvedValue([
    { id: PTY_ID, incarnationId: 'mailbox-incarnation', rootProcessId: 100, cwd: '', title: '' }
  ])
  server.setHookRootEvidenceReader(
    createLocalHookRootEvidenceReader(async () => ({
      pid: 100,
      incarnation: 'mailbox-incarnation'
    }))
  )
})

afterEach(() => {
  server.stop()
  vi.clearAllTimers()
  vi.useRealTimers()
  processReads.forEach((read) => read.mockReset())
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function createHookNamedPane(options: { observes?: boolean } = {}) {
  vi.useFakeTimers()
  const db = createDatabase('orca-hook-named-agent-')
  const identities = new AgentStatusObservedPaneIdentities()
  const deps = agentHookRuntimeDeps(server, identities, () => ({}))
  const { runtime } = await createRuntime(db, {
    launchAgent: null,
    agentHookDeps: {
      getPaneAgentIdentity: deps.getPaneAgentIdentity,
      getAgentStatusSnapshotForPane: deps.getAgentStatusSnapshotForPane,
      readObservedAgentStatusPaneIdentity: deps.readObservedAgentStatusPaneIdentity,
      checkHookAgentPresence: deps.checkHookAgentPresence
    }
  })
  server.subscribeEnrichedStatus((event) =>
    recordObservedAgentStatusPaneIdentity(identities, event, runtime)
  )
  const write = vi.fn((_ptyId: string, _data: string) => true)
  runtime.setPtyController({
    write,
    writeWithSettlement: settledWriteStub(write),
    kill: vi.fn(),
    getSize: () => ({ cols: 80, rows: 24 }),
    getForegroundProcess: async () => foreground,
    supportsForegroundObservation: () => options.observes ?? true,
    listProcesses,
    inspectProcess: async (ptyId) => ({
      foregroundProcess: foreground,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId,
        ptyIncarnationId: runtime['ptysById'].get(ptyId)?.incarnationId ?? '',
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: foreground === 'zsh' ? 'shell' : 'non-shell',
        processName: foreground
      }
    })
  })
  const post = async (payload: Record<string, unknown>, agent = 'claude') => {
    const agentProcess = { pid: AGENT_PID, platform: process.platform, startTime: 'b' }
    const response = await postHookEvent(
      server,
      buildBody(payload, {
        paneKey: PANE_KEY,
        tabId: TAB_ID,
        worktreeId: WORKTREE_ID,
        agentProcess: JSON.stringify(agentProcess),
        ...(agent === 'claude' ? {} : { hookEventName: String(payload.hookEventName) })
      }),
      `/hook/${agent}`
    )
    expect(response.status).toBe(204)
  }
  let sequence = 0
  const paint = async (output: string) => {
    runtime.onPtyData(PTY_ID, output, ++sequence)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  const startClaude = async (event: Record<string, unknown> = TOOL_RUNNING) => {
    for (const payload of [
      { hook_event_name: 'SessionStart', source: 'startup' },
      { hook_event_name: 'UserPromptSubmit', prompt: 'Start the watcher' },
      event
    ]) {
      await post({ session_id: 'session-a', ...payload })
    }
  }
  const send = () => {
    const run = createBoundRun(db, 'Hook-named agent')
    const message = insertDirectRunMessage(db, run.id, 'Only the agent may read this')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    return {
      mailbox: `run:${run.id}`,
      receipt: sendDeliveryHoldWarning(runtime, db, `run:${run.id}`),
      delivered: () => db.getMessageById(message.id)?.delivered_at != null,
      hold: () => runtime.readTerminalMailHold(`run:${run.id}`)?.kind
    }
  }
  return { db, runtime, identities, write, post, paint, startClaude, send }
}

type AgentProcessNow = 'live' | 'exited' | 'stopped' | 'unverifiable'

// Started by hand through sudo: the pane's foreground process never names the agent (#47058).
describe.skipIf(process.platform === 'win32')('mail for an agent only its hooks name', () => {
  it.each<{
    name: string
    delivered: boolean
    event?: Record<string, unknown>
    host?: string
    foreground?: string
    screen?: string
    agentNow?: AgentProcessNow
    observes?: boolean
    replacedPty?: boolean
    hooksOff?: boolean
  }>([
    { name: 'idle over a background shell', delivered: true, event: TURN_ENDED_OVER_SHELL },
    { name: 'mid-turn', delivered: true },
    { name: 'exited to the shell', delivered: false, foreground: 'zsh', agentNow: 'exited' },
    { name: 'exited behind vim', delivered: false, foreground: 'vim', agentNow: 'exited' },
    { name: 'stopped behind vim', delivered: false, foreground: 'vim', agentNow: 'stopped' },
    { name: 'detached behind psql', delivered: false, foreground: 'psql', screen: 'db=> ' },
    { name: 'detached behind another Claude over ssh', delivered: false, foreground: 'ssh' },
    { name: 'inside tmux', delivered: false, host: 'tmux: server', foreground: 'tmux' },
    { name: 'run by a host app that shows its own UI', delivered: false, host: 'node', screen: '' },
    { name: 'unreadable', delivered: false, agentNow: 'unverifiable' },
    { name: 'from the PTY this one replaced', delivered: false, replacedPty: true },
    { name: 'on a host that cannot read the foreground', delivered: false, observes: false },
    { name: 'mid-turn with status hooks turned off', delivered: false, hooksOff: true },
    {
      name: 'at an idle title with status hooks turned off',
      delivered: true,
      hooksOff: true,
      screen: '\x1b]0;✳ Claude Code\x07'
    },
    {
      name: 'unreadable at an idle title',
      delivered: true,
      agentNow: 'unverifiable',
      screen: '\x1b]0;✳ Claude Code\x07'
    }
  ])('$name → $delivered', async (scenario) => {
    host = scenario.host ?? 'sudo'
    foreground = host
    const pane = await createHookNamedPane({ observes: scenario.observes })
    try {
      await pane.startClaude(scenario.event)
      await pane.runtime.listTerminals()
      if (scenario.replacedPty) {
        pane.identities.record(PANE_KEY, {
          kind: 'observed',
          terminalHandle: TERMINAL_HANDLE,
          processIncarnation: `${PTY_ID}:replaced-incarnation`,
          dispatchId: null
        })
      }
      await pane.paint(CLAUDE_COMPOSER)
      foreground = scenario.foreground ?? host
      if (scenario.screen !== undefined) {
        await pane.paint(`\x1b[H\x1b[2J${scenario.screen}`)
      }
      await vi.advanceTimersByTimeAsync(4_000)
      expect(pane.runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()
      if (scenario.hooksOff) {
        server.setStatusHooksEnabled(false)
      }
      const { agentNow = 'live' } = scenario
      probe.mockImplementation(async (_process, _read, _platform, onSuspensionObserved) => {
        if (agentNow !== 'stopped') {
          return agentNow
        }
        onSuspensionObserved?.(true)
        return 'unverifiable'
      })

      const mail = pane.send()
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(pane.write)).toBe(scenario.delivered ? 1 : 0)
      expect(mail.delivered()).toBe(scenario.delivered)
      expect(mail.hold()).toBe(scenario.delivered ? undefined : 'busy-program')
    } finally {
      pane.db.close()
    }
  })

  it.each([
    { name: 'a detached GNU screen', on: 'SCREEN', inFront: 'screen', held: true },
    { name: 'sudo', on: 'sudo', inFront: 'sudo', held: false }
  ])("tells the first message's sender about a hold under $name → $held", async (scenario) => {
    host = scenario.on
    const pane = await holdMidTurnMail(scenario.inFront)
    try {
      const mail = pane.send()
      await vi.advanceTimersByTimeAsync(10_000)

      expect(mail.delivered()).toBe(!scenario.held)
      expect((await mail.receipt)?.message ?? '').toBe(
        scenario.held
          ? `Queued. ${mail.mailbox}'s terminal is running a program Orca does not type into; delivery waits until the agent is back at its prompt.`
          : ''
      )
    } finally {
      pane.db.close()
    }
  })

  async function holdMidTurnMail(inFront: string) {
    const pane = await createHookNamedPane()
    await pane.startClaude()
    await pane.runtime.listTerminals()
    await pane.paint(CLAUDE_COMPOSER)
    foreground = inFront
    await vi.advanceTimersByTimeAsync(4_000)
    processReads.forEach((read) => read.mockClear())
    return { ...pane, countReads: () => processReads.map((read) => read.mock.calls.length) }
  }

  it.each([
    { name: 'a detached agent, even as the pane paints', detached: true, paints: true },
    {
      name: 'an agent behind another program until the pane paints',
      detached: false,
      paints: false
    }
  ])('does not repeat the process reads for $name', async (scenario) => {
    const pane = await holdMidTurnMail('ssh')
    detached = scenario.detached
    try {
      const mail = pane.send()
      await vi.advanceTimersByTimeAsync(1_000)
      const firstReads = pane.countReads()
      expect(listProcesses.mock.calls).toEqual([
        ['local', { ptyIds: [PTY_ID], targetOwnerOnly: true }]
      ])
      for (let second = 0; second < 60; second += 4) {
        if (scenario.paints) {
          await pane.paint(CLAUDE_COMPOSER)
        }
        await vi.advanceTimersByTimeAsync(4_000)
      }

      expect(pane.countReads()).toEqual(firstReads)
      expect(mail.hold()).toBe('busy-program')
    } finally {
      pane.db.close()
    }
  })

  it('keeps types reserved for a waiter out of the mail it types once the agent is back', async () => {
    const pane = await holdMidTurnMail('ssh')
    detached = false
    try {
      const run = createBoundRun(pane.db, 'Reserved types')
      const mailbox = `run:${run.id}`
      const insert = (type: 'status' | 'escalation') =>
        pane.db.insertMessage({
          from: 'term_worker',
          to: mailbox,
          subject: type,
          type,
          runId: run.id,
          deliveryContract: 'current_delivery'
        })
      const [reserved, open] = [insert('status'), insert('escalation')]
      pane.runtime.deliverPendingMessagesForHandle(mailbox, new Set(['status']))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(pointerCount(pane.write)).toBe(0)

      foreground = host
      await pane.paint(CLAUDE_COMPOSER)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(pane.write)).toBe(1)
      expect(pane.db.getMessageById(open.id)?.delivered_at).not.toBeNull()
      expect(pane.db.getMessageById(reserved.id)?.delivered_at).toBeNull()
    } finally {
      pane.db.close()
    }
  })

  it('never answers an Antigravity permission dialog that opens before the Enter', async () => {
    const pane = await createHookNamedPane()
    try {
      const turn = { conversationId: 'conversation-a' }
      await pane.post(
        { hookEventName: 'PreInvocation', lastUserInput: 'Watch the build', ...turn },
        'antigravity'
      )
      await pane.runtime.listTerminals()
      await pane.paint(composer('>'))
      await vi.advanceTimersByTimeAsync(4_000)
      expect(pane.runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()

      pane.write.mockImplementation((_ptyId, data) => {
        if (isMailboxPointer(data)) {
          void pane.paint(AGY_DIALOG)
        }
        return true
      })
      const mail = pane.send()
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(pane.write)).toBe(1)
      expect(pane.write.mock.calls.filter(([, data]) => data === '\r')).toEqual([])
      expect(mail.delivered()).toBe(false)
    } finally {
      pane.db.close()
    }
  })
})
