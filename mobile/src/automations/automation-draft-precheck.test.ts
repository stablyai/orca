import { describe, expect, it } from 'vitest'
import { automationDraftPatch, type AutomationDraft } from './automation-draft'

const original: AutomationDraft = {
  name: 'Nightly checks',
  prompt: 'Run the checks',
  agentId: 'claude',
  setupId: 'setup-1',
  workspaceId: 'worktree-1',
  workspaceMode: 'existing',
  rrule: '0 9 * * 1-5',
  timezone: 'UTC',
  baseBranch: '',
  setupDecision: 'inherit',
  reuseSession: false,
  extraAgentArgs: '',
  precheckCommand: 'npm test',
  precheckTimeout: '60',
  grace: '720'
}

describe('mobile automation precheck merge', () => {
  it('keeps a concurrent command change when only the timeout is edited', () => {
    const draft = { ...original, precheckTimeout: '120' }
    const patch = automationDraftPatch(draft, original, {
      precheck: { command: 'npm run lint', timeoutSeconds: 60, onError: 'run' }
    })
    expect(patch.precheck).toEqual({
      command: 'npm run lint',
      timeoutSeconds: 120,
      onError: 'run'
    })
  })

  it('does not revive a concurrently removed precheck when only the timeout is edited', () => {
    const draft = { ...original, precheckTimeout: '120' }
    const patch = automationDraftPatch(draft, original, { precheck: null })
    expect(patch.precheck).toBeNull()
  })

  it('keeps a concurrent timeout change when only the command is edited', () => {
    const draft = { ...original, precheckCommand: 'npm run lint' }
    const patch = automationDraftPatch(draft, original, {
      precheck: { command: 'npm test', timeoutSeconds: 120 }
    })
    expect(patch.precheck).toEqual({ command: 'npm run lint', timeoutSeconds: 120 })
  })
})
