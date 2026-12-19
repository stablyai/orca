// @vitest-environment happy-dom
// The composer's saved default host keeps a relayed WSL id even while that host folds into its
// direct pairing's row: projects set up through the relay are set up under it.
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { indexExecutionHostsById } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import {
  DIRECT_HOST,
  RELAYED_HOST,
  foldedStatuses,
  relayedWslDefaultHostState
} from '@/lib/workspace/creation/relayed-wsl-default-host.test-support'
import type { ComposerDecisions } from '../composer-decisions'
import { useComposerTargetStore } from './composer-target-store'

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRuntimeStatusByEnvironmentId: () => STATUSES
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCurrentWindowProjectClaim: () => null
}))

// One map, so the hook's memoized host list stays put across renders.
const STATUSES = foldedStatuses()
const initialState = useAppStore.getState()

afterEach(() => {
  useAppStore.setState(initialState, true)
  setRelayedWslHosts([])
})

describe('the composer’s saved default host', () => {
  it('keeps a relayed WSL id while it folds into the direct pairing', () => {
    useAppStore.setState(relayedWslDefaultHostState())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the default host never reads decisions.
    const decisions = {} as ComposerDecisions
    const { result } = renderHook(() => useComposerTargetStore({ persistDraft: false }, decisions))
    // The fold is active here: following it would land on the direct id.
    expect(indexExecutionHostsById(result.current.hostOptions).get(RELAYED_HOST)?.id).toBe(
      DIRECT_HOST
    )
    expect(result.current.defaultWorktreeHostId).toBe(RELAYED_HOST)
  })
})
