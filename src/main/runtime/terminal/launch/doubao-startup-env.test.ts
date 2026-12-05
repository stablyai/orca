import { describe, expect, it } from 'vitest'
import { resolveAgentTerminalCreateOptions } from './runtime-agent-terminal-startup'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

describe('internal Doubao startup environment', () => {
  it('keeps resume identity alongside the exact prompt in the host-built adapter plan', async () => {
    const prompt = '  fictional next task\r\n中文 🚀  '
    const launch = await resolveAgentTerminalCreateOptions(
      // Only launch scope metadata is read; no real store, account, or CLI is accessed.
      { id: 'fixture-worktree', path: process.cwd(), connectionId: null } as TerminalWorkspaceLaunchScope,
      {
        startupAgent: 'doubao', startupPrompt: prompt,
        launchRuntime: {
          platform: 'win32',
          pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
        },
        startupEnv: { ORCA_DOUBAO_RESUME_SESSION_ID: 'fixture-saved-session' },
        orchestrationReportEnv: { FIXTURE_PRECEDENCE: 'report' },
        accountEnv: { FIXTURE_PRECEDENCE: 'account' }
      },
      {
        // This external settings boundary supplies fictional configuration only.
        store: { getSettings: () => ({ agentCmdOverrides: { doubao: 'fixture-not-executed' } }) } as RuntimeStore,
        hostIdentity: 'fixture-local', toSessionOptions: () => undefined
      }
    )
    expect(launch.env).toMatchObject({
      ORCA_DOUBAO_RESUME_SESSION_ID: 'fixture-saved-session',
      ORCA_DOUBAO_PREFILL: prompt,
      ORCA_DOUBAO_CLI: 'fixture-not-executed',
      FIXTURE_PRECEDENCE: 'account'
    })
  })
})
