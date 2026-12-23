// @vitest-environment happy-dom
// Cmd+J scopes a task link's lookup to the checkout New workspace would default to. A saved default
// on a relayed WSL host folded into its direct pairing still picks the setup made through the relay,
// not this computer's.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  foldedStatuses,
  relayedWslDefaultHostState
} from '@/lib/workspace/creation/relayed-wsl-default-host.test-support'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import { parseCmdJTaskSourceUrl } from '@/lib/workspace/search/worktrees/worktree-palette-task-url-match'
import { useWorktreeJumpPaletteTaskUrl } from './use-worktree-jump-palette-task-url'

vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readRuntimeStatuses: () => foldedStatuses()
}))
vi.mock('@/lib/workspace/search/palette/cmd-j-github-url-lookup', () => ({
  lookupCmdJGitHubUrlWorkItem: async () => null
}))

const initialState = useAppStore.getState()
const URL = 'https://github.com/stablyai/orca/pull/4541'

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))
afterEach(() => {
  useAppStore.setState(initialState, true)
  setRelayedWslHosts([])
  vi.unstubAllGlobals()
})

describe('a Cmd+J task link’s default checkout', () => {
  it('is the one set up through the relay when the saved default is a folded relayed WSL id', async () => {
    useAppStore.setState(relayedWslDefaultHostState())
    const taskSourceUrl = parseCmdJTaskSourceUrl(URL)
    const createLookupGuard = createWorktreePaletteRequestGuard()
    const openSession = {}
    const { result } = renderHook(() =>
      useWorktreeJumpPaletteTaskUrl({
        openSession,
        createWorktreeName: URL,
        taskSourceUrl,
        createLookupGuard
      })
    )
    await act(async () => {})
    expect(result.current.currentGitHubWorkItemPreview?.initialRepoId).toBe('repo-relayed')
  })
})
