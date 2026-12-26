import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import { RESUME_COMMAND_REQUIRED } from '../../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { it, expect, vi } from 'vitest'
import { reopenWithCommand } from './cold-restore-resume-startup'
import type { ColdRestoreAgentResumeStartup } from './fresh-spawn-types'

it.each(['available', 'missing', 'cancelled', 'already tried'] as const)(
  'only retries a refused reattach once with its saved command (%s)',
  async (state) => {
    const errors: string[] = []
    const attempts: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the saved agent, command and cancellation flag are read.
    const startup = {
      agent: 'claude',
      command: 'claude --resume saved',
      resumeSource: { cancelled: state === 'cancelled' }
    } as ColdRestoreAgentResumeStartup
    const result = await reopenWithCommand(
      {
        buildColdRestoreAgentResumeStartup: () => (state === 'missing' ? null : startup),
        reportError: (message) => {
          errors.push(message)
        },
        settlePaneAttachAttempt: (outcome) => {
          attempts.push(outcome)
        }
      },
      async (options) => ({
        reopened: true,
        agentResumed: options.resumeWithCommand?.command === 'claude --resume saved'
      }),
      state === 'already tried' ? { resumeWithCommand: startup } : {}
    )
    const ok = state === 'available'
    expect(result).toEqual({ reopened: ok, agentResumed: ok })
    expect(attempts).toEqual(ok ? [] : ['failed'])
    if (!ok) {
      expect(errors[0]).toContain('History')
    }
  }
)

vi.mock('../spawn/main-starts-pane', () => ({ mainStartsPane: () => true }))

it('sends the command on the same terminal when a host refuses an attach-only request', async () => {
  const sent: unknown[] = []
  const transport = {
    connect: async (request: unknown) => {
      sent.push(request)
      if (sent.length === 1) {
        throw new Error(RESUME_COMMAND_REQUIRED)
      }
      return { id: 'old' }
    }
  }
  const startup = {
    agent: 'claude',
    command: 'claude --resume saved',
    resumeProviderSession: { key: 'session_id', id: 'saved' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the paired transport records only the two reattach requests.
  const session = {
    runtimeEnvironmentId: 'paired',
    pane: { id: 'pane' },
    transport,
    deps: {
      paneTransportsRef: { current: new Map([['pane', transport]]) },
      isVisibleRef: { current: true }
    },
    buildColdRestoreAgentResumeStartup: () => startup,
    transportStreamGeneration: 1,
    captureTransportOutputCallbacks: () => ({ generation: 1, callbacks: {} }),
    reattachDeferral: { begin: () => {}, finish: () => {} },
    shouldDeclareHiddenAtSpawn: () => false,
    handleReattachResult: async () => true,
    reportError: (message: string) => {
      throw new Error(message)
    }
  } as unknown as Parameters<typeof startDeferredSessionReattach>[0]
  startDeferredSessionReattach(session, 'old')
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[0]).toMatchObject({ sessionId: 'old', attachOnlyView: true })
  expect(sent[1]).toMatchObject({
    sessionId: 'old',
    command: startup.command,
    resumeProviderSession: startup.resumeProviderSession
  })
  expect(sent[1]).not.toHaveProperty('attachOnlyView')
})
