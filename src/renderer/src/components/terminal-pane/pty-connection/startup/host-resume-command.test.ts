import { it, expect } from 'vitest'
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
