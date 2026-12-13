// @vitest-environment happy-dom
// QA (branch picker on a stopped WSL distro): the picker said "Orca couldn't list local branches"
// instead of the gate's refusal, which names the distro and how to start it.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BranchPickerOptions } from './use-branch-picker'
import { wslDistroStoppedMessage } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const client = vi.hoisted(() => ({
  listRuntimeGitBranches: vi.fn<() => Promise<unknown>>(),
  searchRuntimeRemoteBranches: vi.fn<() => Promise<unknown>>()
}))
vi.mock('@/runtime/source-control/git/runtime-git-branch-client', () => ({
  listRuntimeGitBranches: client.listRuntimeGitBranches,
  searchRuntimeRemoteBranches: client.searchRuntimeRemoteBranches,
  switchRuntimeGitBranch: vi.fn(),
  branchSwitchExistingBranch: () => null
}))

const { useBranchPicker } = await import('./use-branch-picker')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  client.listRuntimeGitBranches.mockReset()
  client.searchRuntimeRemoteBranches.mockReset()
})

const refusal = wslDistroStoppedMessage('orca-qa', false)
const overIpc = (method: string) =>
  new Error(`Error invoking remote method '${method}': WslDistroStoppedError: ${refusal}`)

// One options object: a fresh context per render would re-run the picker's reads forever.
const options: BranchPickerOptions = {
  branch: 'main',
  context: {
    target: { kind: 'local' },
    worktreeId: 'wt',
    worktreePath: '\\\\wsl.localhost\\orca-qa\\home\\qa\\repo'
  },
  repoId: 'repo',
  hostId: 'local',
  hostLabel: 'This computer',
  workspaceLabel: 'repo',
  workspaces: new Map(),
  onOpenWorkspace: () => {},
  onSwitched: () => {}
}

async function openPicker() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const picker = renderHook(() => useBranchPicker(options))
  act(() => picker.result.current.setOpen(true))
  // The remote search waits out its debounce.
  await act(() => vi.advanceTimersByTimeAsync(500))
  return picker
}

it("says a stopped distro refused both branch reads, in the gate's words", async () => {
  client.listRuntimeGitBranches.mockRejectedValue(overIpc('git:listBranches'))
  client.searchRuntimeRemoteBranches.mockRejectedValue(overIpc('git:searchRefs'))
  const { result } = await openPicker()
  expect(result.current.error).toBe(refusal)
  expect(result.current.discoveryError).toBe(refusal)
})

it('keeps the generic message for any other failure', async () => {
  client.listRuntimeGitBranches.mockRejectedValue(new Error('git exited with 128.'))
  client.searchRuntimeRemoteBranches.mockRejectedValue(new Error('git exited with 128.'))
  const { result } = await openPicker()
  expect(result.current.error).toBe("Orca couldn't list local branches. Try reopening the picker.")
  expect(result.current.discoveryError).toMatch(/^Orca couldn't find remote branches/)
})
