import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { assertCliConversationWritersExited } from '../../../../runtime/agent-session/lifecycle/structured-agent-cli-writers'
import { AgentHookServer } from '../../agent-hook-server'
import { refusesPaneResume } from '../../panes/pane-agent-identity'
import {
  GOOD_PANE,
  PANE,
  buildBody,
  ingestProgramStatusOsc,
  postHookEvent
} from '../server.test-fixtures'

const OLD = '10000000-0000-4000-8000-000000000001'
const JOB = '28db7e98-0000-4000-8000-000000000002'
const CLEARED = '30000000-0000-4000-8000-000000000003'

let server: AgentHookServer
let config: string
let transcripts: string
const readForegroundCommandLine = vi.fn<() => Promise<string | null>>()

const transcript = (id: string) => join(transcripts, `${id}.jsonl`)
const boundSession = () => server.getStatusSnapshotForPane(PANE)[0]?.providerSession?.id
const report = (body: string) => ingestProgramStatusOsc(server, `\x1b]7501;${body}\x07`)

async function startServer() {
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: config })
  server.setTerminalPaneLifecycle({
    readForegroundCommandLine,
    confirmShellAlone: async () => true,
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true
  })
}

async function writeJobState(resumeSessionId: string) {
  await mkdir(join(config, 'jobs', JOB.slice(0, 8)), { recursive: true })
  await writeFile(
    join(config, 'jobs', JOB.slice(0, 8), 'state.json'),
    JSON.stringify({
      sessionId: JOB,
      resumeSessionId,
      ...(resumeSessionId === JOB ? {} : { linkScanPath: transcript(resumeSessionId) })
    })
  )
}

/** The attach client removes its own row (`state=clear`) as it leaves. */
function detach() {
  server.ingestTerminalStatus({
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    fromProgramStatus: true,
    removesProgramStatusRow: true,
    payload: { state: 'done', prompt: '', agentType: 'claude' }
  })
}

/** The lookup a report started has read the command line and acted on it. */
async function lookupSettled() {
  await vi.waitFor(() => expect(readForegroundCommandLine).toHaveBeenCalled())
  await readForegroundCommandLine.mock.results.at(-1)!.value
  await new Promise((resolve) => setImmediate(resolve))
}

function leaveClaude() {
  server.reconcileEndedProcessForPaneKeys([PANE], {
    preserveResumeIdentity: true,
    endedPresence: { agent: 'claude', ended: true }
  })
}

/** A turn, then `/background`: Claude forks the session into a job and exits to the shell. */
async function backgroundSession() {
  await postHookEvent(
    server,
    buildBody({ hook_event_name: 'Stop', session_id: OLD, transcript_path: transcript(OLD) })
  )
  leaveClaude()
}

beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'orca-claude-attach-'))
  transcripts = join(config, 'projects', 'repo')
  await mkdir(transcripts, { recursive: true })
  await writeFile(
    transcript(OLD),
    `${JSON.stringify({ type: 'continued-in', sessionId: OLD, continuedInSessionId: JOB })}\n`
  )
  // As Claude 2.1.358 leaves it: the job has no transcript until its first turn.
  await writeJobState(JOB)
  readForegroundCommandLine.mockReset().mockResolvedValue(`claude attach ${JOB.slice(0, 8)}`)
  await startServer()
})

afterEach(async () => {
  server.stop()
  await rm(config, { recursive: true, force: true })
})

it.each([
  ['at rest', 'state=idle:app=claude-code'],
  ['mid-turn', 'state=working:app=claude-code'],
  ['after a finished turn', 'state=done:app=claude-code']
])('keeps the pane on its backgrounded session, attached %s and again', async (_, body) => {
  await backgroundSession()
  for (let attached = 0; attached < 2; attached++) {
    report(body)
    await vi.waitFor(() => {
      expect(boundSession()).toBe(JOB)
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
    })
    report('state=working:app=claude-code')
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      providerSession: { id: JOB, transcriptPath: transcript(JOB) }
    })
    leaveClaude()
    const left = server.paneAgentIdentity(PANE)
    expect(left?.status.providerSession?.id).toBe(OLD)
    expect(refusesPaneResume(left)).toBe(true)
  }
})

it('ends with its command when the client leaves no report', async () => {
  await backgroundSession()
  report('state=working:app=claude-code')
  await vi.waitFor(() => expect(boundSession()).toBe(JOB))
  server.retireProcessAuthority(PANE, { launchRetired: true })
  await vi.waitFor(() => expect(server.paneAgentIdentity(PANE)?.ended).toBe(true))
  expect(boundSession()).not.toBe(JOB)
})

it('binds the session a /clear in the job moved on to', async () => {
  for (const id of [JOB, CLEARED]) {
    await writeFile(transcript(id), `${JSON.stringify({ type: 'system', sessionId: id })}\n`)
  }
  await writeJobState(CLEARED)
  await backgroundSession()
  report('state=idle:app=claude-code')
  await vi.waitFor(() => expect(boundSession()).toBe(CLEARED))
})

it('leaves the session unknown for another job, a plain relaunch, or a session another pane holds', async () => {
  const attach = await readForegroundCommandLine()
  for (const commandLine of ['claude attach 99999999', 'claude --resume', null, attach]) {
    if (commandLine === attach) {
      await postHookEvent(
        server,
        buildBody(
          { hook_event_name: 'Stop', session_id: JOB, transcript_path: transcript(JOB) },
          { paneKey: GOOD_PANE, tabId: 'tab-good' }
        )
      )
    }
    await backgroundSession()
    readForegroundCommandLine.mockClear().mockResolvedValue(commandLine)
    report('state=working:app=claude-code')
    await lookupSettled()
    expect(boundSession()).toBeUndefined()
  }
})

const REPORTS = ['idle', 'working', 'done']

it.each(REPORTS.flatMap((attach) => REPORTS.map((next) => [attach, next])))(
  'names the job only while its client runs: attached %s, detached, then %s',
  async (attach, next) => {
    await backgroundSession()
    report(`state=${attach}:app=claude-code`)
    await vi.waitFor(() => expect(boundSession()).toBe(JOB))
    detach()
    const left = server.paneAgentIdentity(PANE)
    expect(left).toMatchObject({ ended: true, status: { providerSession: { id: OLD } } })
    expect(refusesPaneResume(left)).toBe(true)

    readForegroundCommandLine.mockClear().mockResolvedValue('claude agents')
    for (const state of [next, 'working']) {
      report(`state=${state}:app=claude-code`)
      await lookupSettled()
      expect(boundSession()).not.toBe(JOB)
    }
  }
)

it('ignores a lookup that began before the client left', async () => {
  let answer: (commandLine: string) => void = () => {}
  readForegroundCommandLine.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
  await backgroundSession()
  report('state=idle:app=claude-code')
  await vi.waitFor(() => expect(readForegroundCommandLine).toHaveBeenCalledOnce())
  detach()
  readForegroundCommandLine.mockResolvedValue('claude agents')
  report('state=working:app=claude-code')
  answer(`claude attach ${JOB}`)
  await lookupSettled()
  expect(boundSession()).toBeUndefined()
})

it('proves the job again after a restart', async () => {
  await backgroundSession()
  report('state=idle:app=claude-code')
  await vi.waitFor(() => expect(boundSession()).toBe(JOB))
  server.stop()
  await startServer()
  expect(server.getStatusSnapshotForPane(PANE)).toMatchObject([{ state: 'done' }])
  expect(boundSession()).toBeUndefined()

  report('state=idle:app=claude-code')
  await vi.waitFor(() => expect(boundSession()).toBe(JOB))
})

it('refuses a chat over the attached job even when the chat would close its pane', async () => {
  await backgroundSession()
  report('state=idle:app=claude-code')
  await vi.waitFor(() => expect(boundSession()).toBe(JOB))
  const host = {
    rows: () => server.getStatusSnapshotForPane(PANE),
    observation: server.readCliWriterObservation.bind(server)
  }
  await expect(
    assertCliConversationWritersExited(host, 'claude', JOB, [PANE])
  ).rejects.toMatchObject({
    refusal: { details: { reason: 'conversationHeldElsewhere' } }
  })
})
