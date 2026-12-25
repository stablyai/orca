import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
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

async function writeJobState(resumeSessionId: string) {
  await mkdir(join(config, 'jobs', JOB.slice(0, 8)), { recursive: true })
  await writeFile(
    join(config, 'jobs', JOB.slice(0, 8), 'state.json'),
    JSON.stringify({ sessionId: JOB, resumeSessionId, linkScanPath: transcript(resumeSessionId) })
  )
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
  for (const id of [JOB, CLEARED]) {
    await writeFile(transcript(id), `${JSON.stringify({ type: 'system', sessionId: id })}\n`)
  }
  await writeJobState(JOB)
  readForegroundCommandLine.mockReset().mockResolvedValue(`claude attach ${JOB.slice(0, 8)}`)
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  server.setTerminalPaneLifecycle({
    readForegroundCommandLine,
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true
  })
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
  }
})

it('binds the session a /clear in the job moved on to', async () => {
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
    await vi.waitFor(() => expect(readForegroundCommandLine).toHaveBeenCalledOnce())
    await readForegroundCommandLine.mock.results[0]!.value
    await Promise.resolve()
    expect(boundSession()).toBeUndefined()
  }
})
