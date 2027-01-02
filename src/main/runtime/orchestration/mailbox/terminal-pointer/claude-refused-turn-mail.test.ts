import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import {
  claudeTerminalHost,
  stubClaudeRows
} from '../../../../providers/foreground/process-rows.test-support'
import {
  createBoundRun,
  createDatabase,
  createPaneHookRow,
  createRuntime,
  insertDirectRunMessage,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
const composer = (draft = ''): string =>
  `\x1b[H\x1b[2J\x1b[21;1H${RULE}\r\n❯ ${draft}\r\n${RULE}\r\n  ? for shortcuts\x1b[22;${3 + draft.length}H`
const COMPOSER = `\x1b]0;Claude Code\x07${composer()}`

// The terminal shows Claude's empty composer after each report.
it.each([
  ['API Error: 403 Insufficient user quota', 1],
  ['Not logged in · Please run /login', 0],
  ['Please run /login · API Error: 403 OAuth token has been revoked.', 0],
  ['API Error: 403 OAuth token has been revoked. Please obtain a new token.', 0],
  ['Failed to authenticate. API Error: 403 OAuth token has been revoked.', 0]
])('after a turn that failed with "%s", types %i mail notices', async (message, notices) => {
  vi.useFakeTimers()
  const db = createDatabase('orca-claude-refused-mail-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 160, rows: 40 }
  })
  const print = async (data: string): Promise<void> => {
    runtime.parts.ingestion.onPtyData(PTY_ID, data, Date.now())
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  await runtime.parts.queries.listTerminals()
  await print('\x1b]7501;state=working:app=claude-code\x1b\\')
  const encoded = Buffer.from(message).toString('base64')
  await print(`\x1b]7501;state=blocked:app=claude-code:kind=auth:msg=${encoded}\x1b\\${COMPOSER}`)
  await vi.advanceTimersByTimeAsync(4_000)
  const run = createBoundRun(db, 'Refused turn')
  insertDirectRunMessage(db, run.id, 'Next step')
  runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await vi.advanceTimersByTimeAsync(60_000)

  expect(pointerCount(write)).toBe(notices)
  db.close()
})

/** Claude with CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1: no title and no OSC 7501, only its hooks and screen. */
async function untitledClaude(
  start: 'mid-turn' | 'no-hooks' | 'at-shell' = 'mid-turn',
  now = Date.now()
) {
  vi.useFakeTimers({ now })
  const db = createDatabase('orca-claude-untitled-mail-')
  const { store, runtimeOptions, hook } = createPaneHookRow('claude')
  const foreground = { name: start === 'at-shell' ? 'zsh' : 'claude' }
  const { runtime, write } = await createRuntime(db, {
    launchAgent: start === 'at-shell' ? null : 'claude',
    foregroundProcess: async () => foreground.name,
    confirmForegroundProcess: async () => foreground.name,
    ...runtimeOptions,
    size: { cols: 160, rows: 40 }
  })
  const release = runtime.attachAgentStatusStore(store)
  const print = async (data: string): Promise<void> => {
    runtime.parts.ingestion.onPtyData(PTY_ID, data, Date.now())
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  await runtime.parts.queries.listTerminals()
  if (start === 'mid-turn') {
    hook('UserPromptSubmit')
    await print(composer())
  }
  const run = createBoundRun(db, 'Untitled Claude')
  return {
    runtime,
    foreground,
    hook,
    print,
    write,
    type: () =>
      runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'x', Date.now()),
    send: () => {
      insertDirectRunMessage(db, run.id, 'Report')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    },
    bindNewerRun: () => createBoundRun(db, 'Newer Run'),
    sendToRun: () => {
      const mailbox = `run:${run.id}`
      db.messages.insertMessage({
        from: 'term_worker',
        to: mailbox,
        subject: 'Report',
        type: 'status',
        runId: run.id,
        deliveryContract: 'current_delivery'
      })
      runtime.parts.mail.notifyMessageArrived(mailbox, 'status')
    },
    close: () => {
      release()
      db.close()
    }
  }
}

const enters = (write: { mock: { calls: unknown[][] } }): number =>
  write.mock.calls.filter(([, payload]) => payload === '\r').length

it('types one notice into an untitled Claude once its turn ends, however long and silent the turn is', async () => {
  const claude = await untitledClaude()
  claude.send()
  await vi.advanceTimersByTimeAsync(AGENT_STATUS_STALE_AFTER_MS + 60_000)
  expect(claude.write).not.toHaveBeenCalled()

  claude.hook('Stop')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(claude.write)).toBe(1)
  expect(enters(claude.write)).toBe(1)
  claude.close()
})

it('types mail for the older of two Runs once each turn of an untitled Claude ends', async () => {
  const claude = await untitledClaude()
  await vi.advanceTimersByTimeAsync(2_000)
  claude.bindNewerRun()
  for (const notices of [1, 2]) {
    claude.hook('UserPromptSubmit')
    await claude.print(composer())
    claude.sendToRun()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(pointerCount(claude.write)).toBe(notices - 1)

    claude.hook('Stop')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(claude.write)).toBe(notices)
  }
  claude.close()
})

it('types mail once the turn of an untitled Claude ends, though its background command still runs', async () => {
  const claude = await untitledClaude()
  claude.send()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(claude.write).not.toHaveBeenCalled()

  claude.hook('Stop', {
    background_tasks: [{ id: 'shell-1', type: 'shell', status: 'running', command: 'sleep 999' }]
  })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(claude.write)).toBe(1)
  claude.close()
})

it('points at unread mail again only after a turn that could not reach the model, as one alert', async () => {
  // SQLite stamps mail with the real clock, so the hours below have to end near it.
  const claude = await untitledClaude('mid-turn', Date.now() - 5 * 60 * 60_000)
  const { agentTransitions } = claude.runtime.parts.agents
  const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * 60_000)
  const endTurn = async (
    error?: string,
    message?: string,
    worked = false
  ): Promise<number | undefined> => {
    const prompt = '\nYou have 1 orchestration message. Run `orca orchestration check`.\n'
    claude.hook('UserPromptSubmit', { prompt })
    await vi.advanceTimersByTimeAsync(1_000)
    if (worked) {
      claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } })
      claude.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } })
    }
    claude.hook(error ? 'StopFailure' : 'Stop', { prompt, error, last_assistant_message: message })
    await claude.print(composer())
    await vi.advanceTimersByTimeAsync(10_000)
    return agentTransitions.withLimitSwitch(agentTransitions.latestRow(PANE_KEY)!).attentionTurnAt
  }
  const OVERLOADED = 'API Error: Repeated 529 Overloaded errors. The API is at capacity'
  const REFUSED =
    'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'
  const THROTTLED = 'API Error: Request rejected (429) · Try again in a few seconds.'
  claude.bindNewerRun()
  claude.sendToRun()
  await endTurn()
  expect(pointerCount(claude.write)).toBe(1)

  // The turn its notice started fails, and so does the next one: after one minute, then two.
  expect(await endTurn('server_error', OVERLOADED)).toBeUndefined()
  const firstFailure = agentTransitions.latestRow(PANE_KEY)!.mainAgent!.stateStartedAt
  await minutes(1)
  expect(pointerCount(claude.write)).toBe(2)
  expect(await endTurn('server_error', REFUSED)).toBe(firstFailure)
  await minutes(1)
  expect(pointerCount(claude.write)).toBe(2)
  await minutes(1)
  expect(pointerCount(claude.write)).toBe(3)
  // This one reached its model and worked first, so its failure is news.
  expect(await endTurn('server_error', OVERLOADED, true)).toBeUndefined()

  expect(await endTurn('rate_limit', "You've hit your session limit · resets 3pm")).toBeUndefined()
  await endTurn('authentication_failed', 'Please run /login · API Error: 401')
  await endTurn()

  // Waiting buys no credits.
  await endTurn('rate_limit', "You're out of usage credits. Run /usage-credits to keep using Opus")
  await minutes(60)
  expect(pointerCount(claude.write)).toBe(3)

  // A session limit has the error code of a throttle already told, and can be read before `observe`.
  expect(await endTurn('rate_limit', THROTTLED)).toBeUndefined()
  const row = agentTransitions.latestRow(PANE_KEY)!
  const lead = row.mainAgent!
  const nextFailure = (message: string) => {
    const failure = { error: 'rate_limit', message }
    const mainAgent = { ...lead, stateStartedAt: lead.stateStartedAt + 60_000, failure }
    return agentTransitions.withLimitSwitch({ ...row, mainAgent }).attentionTurnAt
  }
  expect(nextFailure(THROTTLED)).toBe(lead.stateStartedAt)
  expect(nextFailure("You've hit your session limit · resets 3pm")).toBeUndefined()
  await minutes(1)
  expect(pointerCount(claude.write)).toBe(4)

  // Hours after the last failure, the same error is a new outage.
  await minutes(180)
  expect(await endTurn('rate_limit', THROTTLED)).toBeUndefined()
  await minutes(1)
  expect(pointerCount(claude.write)).toBe(5)

  await endTurn()
  await minutes(6 * 60)
  // By now the agent has long chosen to leave that mail.
  await endTurn('server_error', OVERLOADED)
  await minutes(60)
  expect(pointerCount(claude.write)).toBe(5)
  claude.close()
})

// Claude 2.1.358 with prefersReducedMotion prints nothing for 9 s while it waits for its model.
it.each([
  ['its footer', `${composer()}\x1b[24;1H  auto mode on · esc to interrupt\x1b[22;3H`],
  ['its status, as vim keys hide the footer', `${composer()}\x1b[19;1H● Inferring… (19s)\x1b[22;3H`]
])('holds mail for an untitled Claude without hooks whose turn shows in %s', async (_, screen) => {
  const claude = await untitledClaude('no-hooks')
  await claude.print(screen)
  claude.send()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(claude.write).not.toHaveBeenCalled()

  await claude.print(`${composer()}\x1b[19;1H✻ Churned for 25s · done 6:29 PM\x1b[22;3H`)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(claude.write)).toBe(1)
  claude.close()
})

it('types nothing into the shell an untitled Claude exited to', async () => {
  const claude = await untitledClaude()
  claude.hook('Stop')
  claude.foreground.name = 'zsh'
  claude.send()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(claude.write).not.toHaveBeenCalled()
  claude.close()
})

it('holds mail over what a person typed or opened after an untitled Claude ended its turn', async () => {
  const claude = await untitledClaude()
  claude.hook('Stop')
  await vi.advanceTimersByTimeAsync(1_000)
  claude.type()
  await claude.print(composer('please do not del'))
  claude.send()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(claude.write).not.toHaveBeenCalled()

  await claude.print('\x1b[H\x1b[2JWhich one?\r\n  1. This')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(claude.write).not.toHaveBeenCalled()

  await claude.print(composer())
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(claude.write)).toBe(1)
  expect(enters(claude.write)).toBe(1)
  claude.close()
})

it('offers mail that waited at a shell to an untitled Claude a person starts there', async () => {
  const claude = await untitledClaude('at-shell')
  claude.send()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(claude.write).not.toHaveBeenCalled()

  claude.foreground.name = 'claude'
  await claude.print(composer())
  claude.hook('Stop')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(claude.write)).toBe(1)
  expect(enters(claude.write)).toBe(1)
  claude.close()
})

it('holds mail for an untitled Claude while the person writes in an editor it opened', async () => {
  const claude = await untitledClaude()
  const { ptyHost } = claude.runtime.parts
  ptyHost.setPtyController({
    ...ptyHost.ptyController!,
    ...claudeTerminalHost(PTY_ID, 'mailbox-incarnation')
  })
  stubClaudeRows()
  claude.hook('Stop')
  claude.send()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(claude.write)).toBe(1)

  claude.hook('UserPromptSubmit')
  claude.hook('Stop')
  await claude.print(composer())
  await vi.advanceTimersByTimeAsync(4_000)
  stubClaudeRows('open')
  claude.send()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(pointerCount(claude.write)).toBe(1)

  stubClaudeRows()
  await claude.print(composer())
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerCount(claude.write)).toBe(2)
  claude.close()
})
