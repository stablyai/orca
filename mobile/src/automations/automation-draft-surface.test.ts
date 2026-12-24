import { describe, expect, it } from 'vitest'
import { automationCreateParams, newAutomationDraft } from './automation-draft'
import { automationSetupKey, type AutomationTargets } from './automation-target-inventory'
import type { MobileAutomation } from './automation-reply-schema'

const SETUP: AutomationTargets['setups'][number] = {
  id: 'setup-1',
  projectId: 'proj-1',
  hostId: 'local',
  repoId: 'repo-1',
  path: '/repo',
  displayName: 'Repo',
  label: 'Repo',
  setupState: 'ready',
  kind: undefined,
  folderUpgradeGitRootPath: undefined
}

const TARGETS: AutomationTargets = {
  setups: [SETUP],
  workspaces: [],
  sshTargets: [],
  coverage: {
    limit: 0,
    totalCount: 0,
    truncated: false,
    hostScope: { hostIds: [], omittedHostIds: [] }
  }
}

describe('mobile automation create surface', () => {
  it('leaves the surface unset for a new draft and serializes a saved surface when present', () => {
    const unpicked = automationCreateParams(
      {
        ...newAutomationDraft(),
        name: 'Daily',
        prompt: 'Check',
        agentId: 'claude',
        setupId: automationSetupKey(SETUP),
        extraAgentArgs: '--model opus'
      },
      TARGETS
    )
    expect(unpicked.launchSetupPatch).toBeUndefined()
    expect(unpicked.extraAgentArgs).toBe('--model opus')

    const saved: MobileAutomation = {
      id: 'automation-1',
      name: 'Daily',
      prompt: 'Check',
      agentId: 'claude',
      surface: 'terminal',
      projectId: SETUP.projectId,
      workspaceMode: 'new_per_run',
      workspaceId: null,
      enabled: true,
      timezone: 'UTC',
      rrule: '0 9 * * *',
      dtstart: 0,
      nextRunAt: 0,
      baseBranch: null,
      reuseSession: false,
      precheck: null,
      extraAgentArgs: '--model opus',
      missedRunGraceMinutes: 720,
      runContext: unpicked.runContext
    }
    const explicit = automationCreateParams(newAutomationDraft(saved), TARGETS)
    expect(explicit.launchSetupPatch).toEqual({
      surface: 'terminal',
      arguments: { kind: 'legacy-extras', value: '--model opus' }
    })
    expect(explicit.extraAgentArgs).toBeUndefined()
  })
})
