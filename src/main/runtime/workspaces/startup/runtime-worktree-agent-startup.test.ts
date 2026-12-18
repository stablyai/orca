import { describe, expect, it } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { resolveManagedWorktreeCreateStartup } from './managed-worktree-create-startup'
import { buildWorktreeStartupForDraft } from './runtime-worktree-agent-startup'

describe('buildWorktreeStartupForDraft with acceptedEfforts', () => {
  const repo = { path: '/repo', connectionId: null, executionHostId: 'local' as const }
  const launchRuntime = {
    platform: 'linux' as const,
    shell: 'posix' as const,
    launchRuntime: {
      platform: 'linux' as const,
      pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
    }
  }

  it('preserves verified Antigravity --effort xhigh on draft worktree launches', async () => {
    const built = await resolveManagedWorktreeCreateStartup(
      {
        createdWithAgent: 'antigravity',
        startupAgent: 'antigravity',
        startupDraft: 'review the PR',
        startupDraftAgent: 'antigravity',
        startupAgentArgs: null,
        startupSessionOptions: { model: 'gemini-4-neon', effort: 'xhigh' },
        startupAcceptedEfforts: ['low', 'medium', 'high', 'xhigh']
      },
      [],
      {
        agent: async () => {
          throw new Error('unexpected agent startup path')
        },
        draft: (draft, requestedAgent, launchSource, inputs) =>
          buildWorktreeStartupForDraft({
            repo,
            draft,
            requestedAgent,
            originalAgent: inputs?.createdWithAgent ?? requestedAgent,
            agentArgs: inputs?.startupAgentArgs,
            sessionOptions: inputs?.startupSessionOptions,
            acceptedEfforts: inputs?.startupAcceptedEfforts,
            launchSource,
            settings: createGlobalSettingsFixture(),
            getLaunchRuntime: () => launchRuntime
          })
      }
    )

    expect(built.effectiveStartup?.command).toBe("agy '--model' 'gemini-4-neon' '--effort' 'xhigh'")
    expect(built.effectiveDraftPaste).toEqual({ agent: 'antigravity', content: 'review the PR' })
  })
})
