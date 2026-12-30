import { describe, expect, it } from 'vitest'
import type { AutomationCreateInput } from '#shared/automations/automation-definition'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  createAutomation,
  listAutomations,
  updateAutomation,
  type AutomationDefinitionOperations
} from './automation-definition-operations'

function createTestOperations(): AutomationDefinitionOperations {
  const state = getDefaultPersistedState('/tmp/orca-test')
  state.repos = [
    {
      id: 'repo-1',
      name: 'orca',
      path: '/tmp/orca-test/orca',
      defaultBranch: 'main',
      isGitRepo: true,
      addedAt: 1_000
    }
  ]
  return {
    state,
    storageAuthority: 'desktop',
    flush: () => {},
    recordCreated: () => {}
  }
}

describe('automation keepWorkersOpen persistence', () => {
  it('persists keepWorkersOpen: true on create and defaults to false when omitted', () => {
    const ops = createTestOperations()
    const baseInput: AutomationCreateInput = {
      name: 'Triage PRs',
      prompt: 'Check open PRs',
      agentId: 'codex',
      projectId: 'repo-1',
      workspaceMode: 'new_per_run',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000
    }

    const kept = createAutomation(ops, { ...baseInput, name: 'Keep open', keepWorkersOpen: true })
    const defaultAuto = createAutomation(ops, { ...baseInput, name: 'Default auto' })

    expect(kept.keepWorkersOpen).toBe(true)
    expect(defaultAuto.keepWorkersOpen).toBe(false)

    const listed = listAutomations(ops.state)
    expect(listed.find((entry) => entry.id === kept.id)?.keepWorkersOpen).toBe(true)
    expect(listed.find((entry) => entry.id === defaultAuto.id)?.keepWorkersOpen).toBe(false)
  })

  it('normalizes legacy records omitting keepWorkersOpen to false', () => {
    const ops = createTestOperations()
    const created = createAutomation(ops, {
      name: 'Legacy automation',
      prompt: 'Run nightly checks',
      agentId: 'claude',
      projectId: 'repo-1',
      workspaceMode: 'new_per_run',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000
    })

    // Simulate a persisted record from an older Orca build that omitted keepWorkersOpen.
    const stored = ops.state.automations.find((entry) => entry.id === created.id)
    expect(stored).toBeDefined()
    if (stored) {
      delete stored.keepWorkersOpen
    }

    const [listed] = listAutomations(ops.state)
    expect(listed?.keepWorkersOpen).toBe(false)
  })

  it('updates keepWorkersOpen on edit and preserves it across unrelated updates', () => {
    const ops = createTestOperations()
    const created = createAutomation(ops, {
      name: 'Fixer',
      prompt: 'Fix failing checks',
      agentId: 'codex',
      projectId: 'repo-1',
      workspaceMode: 'new_per_run',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1_700_000_000_000
    })

    const enabled = updateAutomation(ops, created.id, { keepWorkersOpen: true })
    expect(enabled.keepWorkersOpen).toBe(true)

    const renamed = updateAutomation(ops, created.id, { name: 'Fixer v2' })
    expect(renamed.keepWorkersOpen).toBe(true)

    const disabled = updateAutomation(ops, created.id, { keepWorkersOpen: false })
    expect(disabled.keepWorkersOpen).toBe(false)
  })
})
