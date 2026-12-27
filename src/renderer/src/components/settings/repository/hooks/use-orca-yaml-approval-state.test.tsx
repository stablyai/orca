// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { hashOrcaHookContent } from '#shared/hashing/orca-hook-content-hash'
import { withOrcaHookScriptConfirmed } from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { useAppStore } from '@/store'
import { useOrcaYamlApprovalState } from './use-orca-yaml-approval-state'

vi.mock('@/runtime/repo-hooks/remote-orca-hook-trust', () => ({
  isPairedRuntimeHostId: () => false,
  readPairedHostOrcaHookTrust: vi.fn(),
  reposForPairedHookTrustHost: (repos: unknown[]) => repos,
  subscribePairedHostOrcaHookTrust: () => () => {}
}))

describe('useOrcaYamlApprovalState', () => {
  beforeEach(() => {
    useAppStore.setState({
      repos: [
        {
          id: 'r1',
          displayName: 'Repo 1',
          path: '/repo-1',
          badgeColor: '#336699',
          addedAt: 1,
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          hookSettings: {
            mode: 'auto',
            scripts: { setup: '', archive: '' },
            setupTrustPolicy: 'per-version'
          }
        }
      ],
      trustedOrcaHooks: {}
    })
  })

  it('requires re-approval when setup changes from an approved V1 hash to an unapproved V2 hash', () => {
    const hashV1 = hashOrcaHookContent('pnpm install')
    const hashV2 = hashOrcaHookContent('pnpm install --frozen-lockfile')
    const trust: PersistedTrustedOrcaHooks = withOrcaHookScriptConfirmed({}, 'r1', 'setup', hashV1)
    useAppStore.setState({ trustedOrcaHooks: trust })

    const approvedV1 = renderHook(() =>
      useOrcaYamlApprovalState('r1', LOCAL_EXECUTION_HOST_ID, {
        setupTrustPolicy: 'per-version',
        hasSharedSetup: true,
        currentSetupContentHash: hashV1
      })
    )
    expect(approvedV1.result.current.approvalKind).toBe('version')
    expect(approvedV1.result.current.isApproved).toBe(true)
    expect(approvedV1.result.current.hasPartialApproval).toBe(false)

    const unapprovedV2 = renderHook(() =>
      useOrcaYamlApprovalState('r1', LOCAL_EXECUTION_HOST_ID, {
        setupTrustPolicy: 'per-version',
        hasSharedSetup: true,
        currentSetupContentHash: hashV2
      })
    )
    expect(unapprovedV2.result.current.approvalKind).toBe('partial')
    expect(unapprovedV2.result.current.isApproved).toBe(false)
    expect(unapprovedV2.result.current.hasPartialApproval).toBe(true)
  })

  it('keeps stored version approvals revocable when the current branch has no shared setup', () => {
    const hashV1 = hashOrcaHookContent('pnpm install')
    useAppStore.setState({
      trustedOrcaHooks: withOrcaHookScriptConfirmed({}, 'r1', 'setup', hashV1)
    })

    const noSharedSetup = renderHook(() =>
      useOrcaYamlApprovalState('r1', LOCAL_EXECUTION_HOST_ID, {
        setupTrustPolicy: 'per-version',
        hasSharedSetup: false,
        currentSetupContentHash: null
      })
    )
    expect(noSharedSetup.result.current.approvalKind).toBe('partial')
    expect(noSharedSetup.result.current.isApproved).toBe(false)
    expect(noSharedSetup.result.current.hasPartialApproval).toBe(true)
  })
})
