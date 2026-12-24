import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../../server.test-fixtures'
import type { AgentTransition } from '../../../../../../shared/agent-status/lifecycle/agent-transitions'
import { AgentTransitionDetector } from '../../../../observations/agent-transition-detector'
import type { HookRootEvidence } from '../../../../../../shared/agent-hook-listener/presence/hook-process-root-evidence'
import { confirmsMailWake } from '../../../../../runtime/orchestration/mailbox/routing/mail-wake-obligation'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

// Captured from Claude 2.1.355 on `--resume` under another account (#64386): its "This session belongs to
// another account" screen sends this report and the resume SessionStart hook within ~30 ms of each other.
const DIALOG_OPEN = '\x1b]7501;state=blocked:app=claude-code:msg=ZGlhbG9nIG9wZW4=\x07'
const IDLE = '\x1b]7501;state=idle:app=claude-code\x07'
const SESSION_ID = '11111111-2222-4333-8444-555555555555'
const AGENT_PROCESS = JSON.stringify({ pid: 5150, platform: 'linux', startTime: 'birth-5150' })

let server: AgentHookServer
let transitions: (AgentTransition | null)[]

const row = () => server.getStatusSnapshotForPane(PANE)[0]!
const dialogOpens = (): void => void ingestProgramStatusOsc(server, DIALOG_OPEN)
const sessionStarts = async (overrides?: Parameters<typeof buildBody>[1]): Promise<void> => {
  const event = { hook_event_name: 'SessionStart', source: 'resume', session_id: SESSION_ID }
  const body = buildBody(event, overrides)
  expect((await postHookEvent(server, body)).status).toBe(204)
}

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  transitions = []
  const detector = new AgentTransitionDetector({
    resolveTabWorktreeId: () => 'wt-1',
    subscribeToPtyExit: () => () => {},
    now: Date.now
  })
  detector.subscribe((change) => {
    if (change.kind === 'moved') {
      transitions.push(change.transition)
    }
  })
  detector.attach(server)
})

afterEach(() => {
  server.stop()
  vi.useRealTimers()
})

describe('a dialog Claude opens while resuming', () => {
  it.each([
    ['before', [dialogOpens, () => sessionStarts()]],
    ['after', [() => sessionStarts(), dialogOpens]]
  ])('needs the user once when it is reported %s the SessionStart hook', async (_order, steps) => {
    for (const step of steps) {
      await step()
    }

    expect(row()).toMatchObject({ state: 'blocked', providerSession: { id: SESSION_ID } })
    expect(row().turnStartedAt).toBeUndefined()
    expect(transitions.filter((transition) => transition === 'needs-input')).toHaveLength(1)

    ingestProgramStatusOsc(server, IDLE)
    expect(row()).toMatchObject({ state: 'done', sessionBoundary: true })
    expect(row().turnStartedAt).toBeUndefined()
  })

  it('still proves the resumed process to the mail wake that started it', async () => {
    dialogOpens()
    await sessionStarts({ launchToken: 'wake-1' })

    const slept = {
      paneKey: PANE,
      worktreeId: 'wt-1',
      agent: 'claude' as const,
      providerSession: { key: 'session_id' as const, id: SESSION_ID },
      prompt: '',
      state: 'done' as const,
      capturedAt: 1,
      updatedAt: 1,
      mailWake: {
        id: 'wake-1',
        startedAt: 1,
        attempt: { ptyId: 'pty-1', incarnationId: 'inc-1', launchToken: 'wake-1', startedAt: 1 }
      }
    }
    expect(row().state).toBe('blocked')
    expect(confirmsMailWake(slept, row(), 'pty-1')).toBe(true)
  })

  it('settles on idle after a late process check restates the kept dialog', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const asked = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<HookRootEvidence>()
    server.setHookRootEvidenceReader(() => {
      asked.resolve()
      return answer.promise
    })
    dialogOpens()
    const started = sessionStarts({ agentProcess: AGENT_PROCESS })
    await asked.promise
    await vi.advanceTimersByTimeAsync(500)
    await started

    const unproven = row().observation
    answer.resolve({ verdict: 'root' })
    await vi.advanceTimersByTimeAsync(0)
    expect(row().observation).not.toEqual(unproven)
    expect(row().state).toBe('blocked')

    ingestProgramStatusOsc(server, IDLE)
    expect(row()).toMatchObject({ state: 'done', sessionBoundary: true })
  })
})
