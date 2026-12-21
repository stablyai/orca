import { describe, expect, it } from 'vitest'
import { automationCreateParams, newAutomationDraft } from './automation-draft'
import { automationSetupKey, type AutomationTargets } from './automation-target-inventory'

const SETUP: AutomationTargets['setups'][number] = {
  id: 'setup-1',
  projectId: 'proj-1',
  hostId: 'local',
  repoId: 'repo-1',
  path: '/repo',
  displayName: 'Repo',
  label: 'Repo',
  setupState: 'ready'
}

const TARGETS: AutomationTargets = {
  setups: [SETUP],
  workspaces: [],
  sshTargets: [],
  coverage: { totalCount: 0, truncated: false }
}

describe('mobile automation create surface', () => {
  it('sends an explicit picked surface on create and omits launchSetupPatch when none is picked', () => {
    const base = {
      ...newAutomationDraft(),
      name: 'Daily',
      prompt: 'Check',
      agentId: 'claude',
      setupId: automationSetupKey(SETUP)
    }

    const pickedTerminal = automationCreateParams({ ...base, surface: 'terminal' }, TARGETS)
    expect(pickedTerminal.launchSetupPatch).toEqual({ surface: 'terminal' })
    expect(pickedTerminal.extraAgentArgs).toBeUndefined()

    const unpicked = automationCreateParams(base, TARGETS)
    expect(unpicked.launchSetupPatch).toBeUndefined()
  })
})
