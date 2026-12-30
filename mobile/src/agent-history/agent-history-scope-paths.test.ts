import { expect, it } from 'vitest'
import { aiVaultSessionAt } from '../../../src/shared/ai-vault/session-display/ai-vault-session-test-fixture'
import {
  deriveMobileAiVaultScopePaths,
  mobileAiVaultScanScopeArgs
} from './agent-history-scope-paths'
import { buildMobileAgentHistorySections } from './agent-history-sections'

it('keeps unrelated sessions out of Workspace and Project when the catalog has no scope', () => {
  const workspace = { worktreeId: 'active', repoId: 'app', path: '/work/app' }
  const sessions = [aiVaultSessionAt('/work/app'), aiVaultSessionAt('/work/other')]
  const displayed = (scope: 'workspace' | 'project' | 'all', scopeFilterPaths: string[]) =>
    buildMobileAgentHistorySections(sessions, {
      scope,
      scopeFilterPaths,
      query: '',
      agents: ['claude'],
      sessionKind: 'all',
      sort: 'updated'
    }).flatMap((section) => section.data.map((session) => session.id))

  for (const scope of ['workspace', 'project'] as const) {
    const missingPaths = deriveMobileAiVaultScopePaths(scope, null, [])
    expect(displayed(scope, missingPaths)).toEqual([])
    expect(mobileAiVaultScanScopeArgs(scope, missingPaths)).toBeNull()

    const recoveredPaths = deriveMobileAiVaultScopePaths(scope, workspace, [workspace])
    expect(mobileAiVaultScanScopeArgs(scope, recoveredPaths)).toEqual({
      scopePaths: ['/work/app'],
      scopeOnly: true
    })
    expect(displayed(scope, recoveredPaths)).toEqual(['/work/app'])
  }

  expect(displayed('all', [])).toEqual(['/work/app', '/work/other'])
  expect(mobileAiVaultScanScopeArgs('all', [])).toEqual({ scopePaths: [] })
})
