import { describe, expect, it } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  readWorkspaceCleanupHostRules,
  serializeWorkspaceCleanupRulesForHost
} from './use-workspace-cleanup-host-rules'
import { setWorkspaceCleanupRuleEnabled } from './workspace-cleanup-rule-keys'

describe('readWorkspaceCleanupHostRules', () => {
  it('preserves an older remote host archive action across unrelated edits without silently flipping to delete', () => {
    const legacyHostPolicy = {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 14, action: 'archive' as const }
    }
    const read = readWorkspaceCleanupHostRules({ workspaceCleanupPolicy: legacyHostPolicy })
    expect(read).toEqual({
      state: 'ready',
      rules: {
        ...legacyHostPolicy,
        inactive: { ...legacyHostPolicy.inactive, discardLocalChanges: false }
      },
      supportsDiscardLocalChanges: false,
      supportsBotWorkspaces: true
    })
    if (read.state !== 'ready') {
      throw new Error('Expected ready host rules')
    }

    // Disabling an unrelated rule must not rewrite the remote host's inactive.action to 'delete'.
    const afterDisablingBot = setWorkspaceCleanupRuleEnabled(read.rules, 'botWorkspaces', false)
    expect(
      serializeWorkspaceCleanupRulesForHost(afterDisablingBot, read.supportsBotWorkspaces).inactive
    ).toEqual({ enabled: true, afterDays: 14, action: 'archive' })

    // Explicitly re-enabling the inactive rule still switches action to 'delete' (which runs preview).
    const afterReenablingInactive = setWorkspaceCleanupRuleEnabled(read.rules, 'inactive', true)
    expect(afterReenablingInactive.inactive).toEqual({
      enabled: true,
      afterDays: 14,
      action: 'delete',
      discardLocalChanges: false
    })
  })
})
