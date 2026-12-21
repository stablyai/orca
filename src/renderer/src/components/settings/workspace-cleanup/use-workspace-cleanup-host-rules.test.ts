// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  readWorkspaceCleanupHostRules,
  serializeWorkspaceCleanupRulesForHost,
  useWorkspaceCleanupHostRules
} from './use-workspace-cleanup-host-rules'
import { setWorkspaceCleanupRuleEnabled } from './workspace-cleanup-rule-keys'

const hostPolicies = new Map<string, WorkspaceCleanupRules>()

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { environmentId: string },
    method: string,
    params?: { workspaceCleanupPolicy: WorkspaceCleanupRules }
  ) => {
    if (method === 'settings.update' && params) {
      hostPolicies.set(target.environmentId, params.workspaceCleanupPolicy)
    }
    return { settings: { workspaceCleanupPolicy: hostPolicies.get(target.environmentId) } }
  }
}))

describe('readWorkspaceCleanupHostRules', () => {
  it('preserves an older remote host archive action across unrelated edits without silently flipping to delete', () => {
    const legacyHostPolicy = {
      ...getDefaultWorkspaceCleanupRules(),
      inactive: { enabled: true, afterDays: 14, action: 'archive' as const }
    }
    const read = readWorkspaceCleanupHostRules({ workspaceCleanupPolicy: legacyHostPolicy })
    expect(read).toEqual({
      state: 'ready',
      rules: legacyHostPolicy,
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
      action: 'delete'
    })
  })
})

describe('useWorkspaceCleanupHostRules', () => {
  const botEnabled = (rules: ReturnType<typeof useWorkspaceCleanupHostRules>): boolean | null =>
    rules.hostRules.state === 'ready' ? rules.hostRules.rules.botWorkspaces.enabled : null

  it('keeps sibling panes for the same remote host in sync without cross-talk', async () => {
    const enabled = setWorkspaceCleanupRuleEnabled(
      getDefaultWorkspaceCleanupRules(),
      'botWorkspaces',
      true
    )
    hostPolicies.set('env-a', enabled)
    hostPolicies.set('env-b', enabled)
    const mount = (environmentId: string) =>
      renderHook(() =>
        useWorkspaceCleanupHostRules({ kind: 'environment', environmentId }, null, () => {})
      )
    const botsPane = mount('env-a')
    const cleanupPane = mount('env-a')
    const otherHostPane = mount('env-b')
    await waitFor(() => {
      expect(botEnabled(botsPane.result.current)).toBe(true)
      expect(botEnabled(cleanupPane.result.current)).toBe(true)
      expect(botEnabled(otherHostPane.result.current)).toBe(true)
    })

    await act(() =>
      botsPane.result.current.update(
        setWorkspaceCleanupRuleEnabled(enabled, 'botWorkspaces', false)
      )
    )
    expect(botEnabled(botsPane.result.current)).toBe(false)
    expect(botEnabled(cleanupPane.result.current)).toBe(false)
    expect(botEnabled(otherHostPane.result.current)).toBe(true)

    botsPane.unmount()
    await act(() => cleanupPane.result.current.update(enabled))
    expect(botEnabled(cleanupPane.result.current)).toBe(true)
    expect(botEnabled(otherHostPane.result.current)).toBe(true)
  })
})
