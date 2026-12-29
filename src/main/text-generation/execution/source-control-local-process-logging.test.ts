import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeSpawnedChild } from '#shared/__fixtures__/fake-spawned-child'
import type * as lockRemoval from '#shared/file-write/windows-transient-lock-removal'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type * as promptFiles from '../prompts/source-control-prompt-files'
import { stageLocalPromptFiles } from '../prompts/source-control-prompt-files'
import {
  captureConsole,
  expectNoMarkers,
  MARKERS,
  type ConsoleCall
} from '../failures/failure-log-containment.test-support'
import { killSourceControlAgentProcess } from './source-control-agent-termination'
import { runLocalSourceControlPlan } from './source-control-local-process'

vi.mock('../prompts/source-control-prompt-files', async (importOriginal) => ({
  ...(await importOriginal<typeof promptFiles>()),
  stageLocalPromptFiles: vi.fn()
}))
vi.mock('#shared/file-write/windows-transient-lock-removal', async (importOriginal) => ({
  ...(await importOriginal<typeof lockRemoval>()),
  removeTree: vi.fn()
}))
vi.mock('./source-control-agent-termination', () => ({
  killSourceControlAgentProcess: vi.fn()
}))

function markedError(): Error {
  return Object.assign(
    new Error(`spawn failed ${MARKERS.msg} ${MARKERS.argv}`, {
      cause: new Error(MARKERS.nest)
    }),
    { code: MARKERS.code, path: MARKERS.path, spawnargs: [MARKERS.argv] }
  )
}

let consoleCapture: ReturnType<typeof captureConsole>
let calls: ConsoleCall[]
beforeEach(() => {
  consoleCapture = captureConsole()
  calls = consoleCapture.calls
  vi.mocked(stageLocalPromptFiles).mockImplementation((plan) => plan)
  vi.mocked(removeTree).mockResolvedValue(undefined)
  vi.mocked(killSourceControlAgentProcess).mockResolvedValue(undefined)
})
afterEach(() => {
  consoleCapture.restore()
  vi.clearAllMocks()
})

function run(
  spawnAgent: Parameters<typeof runLocalSourceControlPlan>[0]['spawnAgent'],
  timeoutMs?: number
) {
  return runLocalSourceControlPlan({
    plan: { binary: 'agent', args: [MARKERS.argv], stdinPayload: null, label: MARKERS.label },
    cwd: process.cwd(),
    env: {},
    operation: 'dictation-cleanup',
    spawnAgent,
    ...(timeoutMs ? { timeoutMs } : {})
  })
}

function expectSpawnFailure(message: string) {
  expect(calls).toStrictEqual([
    { level: 'error', args: [message, { operation: 'dictation-cleanup' }] }
  ])
}

describe('local generator failure logs', () => {
  it('logs only the operation when the generator cannot be spawned', async () => {
    const execution = run(() => {
      throw markedError()
    })

    expect((await execution.result).success).toBe(false)
    expectSpawnFailure('[commit-message] Failed to spawn local generator:')
    expectNoMarkers(calls)
  })

  it('logs only the operation when the generator fails after spawning', async () => {
    const child = createFakeSpawnedChild()
    const execution = run(() => child)
    child.emit('error', markedError())

    expect((await execution.result).success).toBe(false)
    expectSpawnFailure('[commit-message] Local generator failed after spawn:')
    expectNoMarkers(calls)
  })

  it('logs a fixed line when terminating the generator fails', async () => {
    vi.mocked(killSourceControlAgentProcess).mockRejectedValue(markedError())
    const child = createFakeSpawnedChild()
    const execution = run(() => child, 5)

    expect(await execution.result).toMatchObject({ success: false, errorCode: 'timedOut' })
    await vi.waitFor(() =>
      expect(calls).toEqual([
        { level: 'error', args: ['[commit-message] Local generator termination failed'] }
      ])
    )
    child.emit('close', null)
    await execution.processClosed
    expectNoMarkers(calls)
  })

  it('logs a fixed line when the staged prompt cannot be removed', async () => {
    vi.mocked(stageLocalPromptFiles).mockImplementation((plan, onDirectory) => {
      onDirectory(`/tmp/${MARKERS.path}`)
      return plan
    })
    vi.mocked(removeTree).mockRejectedValue(markedError())
    const child = createFakeSpawnedChild()
    const execution = run(() => child)
    child.stdout.emit('data', Buffer.from('cleaned words'))
    child.emit('exit', 0, null)
    child.emit('close', 0)

    expect((await execution.result).success).toBe(true)
    await execution.processClosed
    await vi.waitFor(() =>
      expect(calls).toEqual([
        { level: 'error', args: ['[commit-message] Failed to remove generation prompt'] }
      ])
    )
    expectNoMarkers(calls)
  })
})
