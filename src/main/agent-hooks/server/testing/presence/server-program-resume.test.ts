import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { AgentHookServer } from '../../agent-hook-server'
import { readProgramResumeSession } from '../../program-status/program-resume-session'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let server: AgentHookServer

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => {
  vi.useRealTimers()
  server.stop()
})

const status = (body: string) => ingestProgramStatusOsc(server, `\x1b]7501;${body}\x1b\\`)
const resume = (...argv: string[]) =>
  server.ingestProgramResume(PANE, { command: argv.length > 0 ? { argv } : null })
const session = () => server.getStatusSnapshotForPane(PANE)[0]?.providerSession?.id

it('names a hookless pane’s conversation, whichever report arrives first', async () => {
  await resume('copilot', '--resume=one')
  status('state=working:app=copilot')
  expect(session()).toBe('one')
  await resume('copilot', '--resume=two')
  expect(session()).toBe('two')
  status('state=idle:app=copilot')
  expect(session()).toBe('two')
})

it('never gives a pane another agent’s or an ended program’s conversation', async () => {
  await resume('copilot', '--resume=one')
  status('state=working:app=kimi')
  expect(session()).toBeUndefined()
  await resume('kimi', '-r', 'ended')
  expect(session()).toBe('ended')
  await resume()
  status('state=idle:app=kimi')
  status('state=working:app=copilot')
  expect(server.getStatusSnapshotForPane(PANE)[0]?.agentType).toBe('copilot')
  expect(session()).toBeUndefined()
})

it('retires a conversation its user quit, but not one a kill or a new chat left', async () => {
  const refused: unknown[] = []
  server.setPaneStatusClearListener((clear) => {
    if ('refusedResume' in clear) {
      refused.push(clear.refusedResume?.providerSession.id)
    }
  })
  const exit = () =>
    server.reconcileEndedProcessForPaneKeys([PANE], {
      preserveResumeIdentity: true,
      confirmedExit: 'proven'
    })
  status('state=working:app=copilot')
  await resume('copilot', '--resume=one')
  await resume()
  exit()
  expect(refused).toEqual([])

  status('state=working:app=copilot')
  await resume('copilot', '--resume=two')
  const quit = (id: string) =>
    server.ingestProgramResume(PANE, {
      command: null,
      quit: { argv: ['copilot', `--resume=${id}`] }
    })
  await quit('one')
  exit()
  expect(refused).toEqual([])
  await quit('two')
  expect(refused).toEqual(['two'])
})

it('retires a quit conversation once, whether or not another exit follows', async () => {
  const saved = (id: string): SleepingAgentSessionRecord => ({
    paneKey: PANE,
    worktreeId: 'wt',
    agent: 'kimi',
    providerSession: { key: 'session_id', id },
    prompt: '',
    state: 'done',
    capturedAt: Date.now(),
    updatedAt: Date.now(),
    origin: 'live'
  })
  const retireSavedRecord = vi.fn(() => saved('k1'))
  server.setTerminalPaneLifecycle({
    readSavedRecord: () => saved('k1'),
    retireSavedRecord,
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true
  })
  status('state=working:app=kimi-code')
  await resume('kimi', '-r', 'k1')
  await resume()
  await server.ingestProgramResume(PANE, { command: null, quit: { argv: ['kimi', '-r', 'other'] } })
  expect(retireSavedRecord).not.toHaveBeenCalled()
  await server.ingestProgramResume(PANE, { command: null, quit: { argv: ['kimi', '-r', 'k1'] } })
  expect(retireSavedRecord).toHaveBeenCalledOnce()
  server.reconcileEndedProcessForPaneKeys([PANE], {
    preserveResumeIdentity: true,
    confirmedExit: 'proven'
  })
  expect(server.paneAgentIdentity(PANE)).toMatchObject({ ended: true })
  expect(server.paneAgentIdentity(PANE)).not.toHaveProperty('resumeKept')
  expect(retireSavedRecord).toHaveBeenCalledOnce()
})

it('leaves the conversation a hook named alone', async () => {
  await postHookEvent(
    server,
    buildBody({ hook_event_name: 'UserPromptSubmit', session_id: 'from-hook', prompt: 'hi' }),
    '/hook/kimi'
  )
  await resume('kimi', '-r', 'other')
  expect(session()).toBe('from-hook')

  // Hooks fall silent long enough for the program's own status to take the row over.
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 130_000)
  status('state=blocked:kind=question:app=kimi')
  status('state=working:app=kimi')
  expect(server.getStatusSnapshotForPane(PANE)[0]?.observation?.origin).toBe('osc')
  await resume('kimi', '-r', 'another')
  expect(session()).toBe('from-hook')
  vi.restoreAllMocks()
})

it.skipIf(process.platform === 'win32')('reads only a known agent’s safe session', async () => {
  const read = async (...argv: string[]) => {
    const found = await readProgramResumeSession({ argv })
    return found && [found.agent, found.providerSession.id, found.providerSession.transcriptPath]
  }
  expect(await read('/usr/bin/omp', '--restore', '/s/2026-01-01_o_1.jsonl', '--yolo')).toEqual([
    'omp',
    'o_1',
    '/s/2026-01-01_o_1.jsonl'
  ])
  expect(await read('/usr/bin/omp')).toBeNull()
  expect(await read('copilot', '--resume=-rf')).toBeNull()
  expect(await read('nvim', '--session', 'x')).toBeNull()
})

it.skipIf(process.platform === 'win32')('finds the transcript behind a Pi session id', async () => {
  const agentDir = await mkdtemp(join(tmpdir(), 'orca-pi-resume-'))
  try {
    const folder = join(agentDir, 'sessions', '--work-my-app--')
    await mkdir(folder, { recursive: true })
    const transcriptPath = join(folder, '2026-01-01T00-00-00-000Z_abc.jsonl')
    await writeFile(transcriptPath, '')
    const find = (id: string) =>
      readProgramResumeSession({
        argv: ['pi', '--agent-dir', agentDir, '--session', id],
        cwd: '/work/my-app'
      })
    expect((await find('abc'))?.providerSession).toEqual({
      key: 'session_id',
      id: 'abc',
      cwd: '/work/my-app',
      transcriptPath
    })
    expect(await find('bc')).toBeNull()
  } finally {
    await rm(agentDir, { recursive: true, force: true })
  }
})
