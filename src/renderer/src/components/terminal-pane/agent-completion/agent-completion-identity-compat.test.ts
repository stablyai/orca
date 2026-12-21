import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentCompletionDispatchMeta,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'
import type { RecognizedAgentProcess } from '../../../../../shared/agent-status/process/agent-process-recognition'
import { createAgentCompletionCoordinator } from './agent-completion-coordinator'

const START = 1_800_000_000_000
const DONE_AT = START + 10_000
let paneSeq = 0
const cleanups: (() => void)[] = []

type OmpLaneOptions = {
  hookAgentType: 'omp' | 'pi'
  workingTitle?: string
  idleTitle?: string
}

function createOmpLanes({
  hookAgentType,
  workingTitle = '⠋ π - cwd',
  idleTitle = 'π - cwd'
}: OmpLaneOptions) {
  const paneKey = `tab-${++paneSeq}:11111111-1111-4111-8111-111111111111`
  const completions: { lane: 'hook' | 'pty'; title: string; meta?: AgentCompletionDispatchMeta }[] =
    []
  const sharedOptions = {
    paneKey,
    getPtyId: () => 'pty-1',
    inspectProcess: async () => ({ foregroundProcess: null, hasChildProcesses: false }),
    isLive: () => true
  }
  const hook = createAgentCompletionCoordinator({
    ...sharedOptions,
    statusLane: 'hook',
    usesHookTurnEnds: () => false,
    dispatchCompletion: (title, meta) => completions.push({ lane: 'hook', title, meta }),
    readCurrentAgentStatus: () => undefined,
    subscribeCurrentAgentStatus: () => () => {}
  })
  const pty = createAgentCompletionCoordinator({
    ...sharedOptions,
    statusLane: 'pty',
    dispatchCompletion: (title, meta) => completions.push({ lane: 'pty', title, meta }),
    shouldSuppressProcessReplacementCompletion: () => false,
    shouldSuppressConfirmedProcessExitCompletion: () => false
  })
  cleanups.push(() => {
    hook.dispose()
    pty.dispose()
  })

  const hookStatus = (
    overrides: Partial<AgentCompletionStatusSnapshot>
  ): AgentCompletionStatusSnapshot => ({
    state: 'working',
    prompt: 'fix it',
    agentType: hookAgentType,
    stateStartedAt: START,
    ...overrides
  })
  const omp: RecognizedAgentProcess = { agent: 'omp', processName: 'omp' }
  const replacement: RecognizedAgentProcess = { agent: 'claude', processName: 'claude' }

  pty.observeTitle(workingTitle)
  hook.observeHookStatus(hookStatus({}))
  hook.observeHookStatus(hookStatus({ state: 'done', stateStartedAt: DONE_AT }))
  vi.advanceTimersByTime(2_000)
  pty.establishHostAttestedAgentEvidence()
  pty.observeTitle(idleTitle)
  pty.observeForegroundAgentProcess(omp)
  pty.observeForegroundAgentProcess(replacement)
  return completions
}

function expectHookCompletionOnly(completions: ReturnType<typeof createOmpLanes>): void {
  expect(completions).toHaveLength(1)
  expect(completions[0]).toMatchObject({ lane: 'hook', meta: { source: 'hook' } })
}

describe('Pi-compatible title and hook completion identity', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DONE_AT)
  })
  afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn())
    vi.useRealTimers()
  })

  it('an idle Pi title frame does not re-announce a hook-named omp turn', () => {
    expectHookCompletionOnly(createOmpLanes({ hookAgentType: 'omp' }))
  })

  it('an omp -> claude process replacement does not re-announce a hook-named pi turn', () => {
    expectHookCompletionOnly(createOmpLanes({ hookAgentType: 'pi' }))
  })

  it.each([
    { hookAgentType: 'omp', workingTitle: '⠋ π - gemini-project', idleTitle: 'π - gemini-project' },
    { hookAgentType: 'pi', workingTitle: '⠋ OMP - cwd', idleTitle: 'OMP - cwd' },
    { hookAgentType: 'pi', workingTitle: '⠋ π - cwd', idleTitle: 'OMP' },
    {
      hookAgentType: 'pi',
      workingTitle: '🔵 OMP : gemini-project',
      idleTitle: '🔵 OMP > gemini-project'
    }
  ] as const)(
    '$hookAgentType hook turn dedupes its Pi-compatible $idleTitle title frame',
    (titles) => {
      expectHookCompletionOnly(createOmpLanes(titles))
    }
  )
})
