// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import {
  AGENT_DETECTION_LOCAL_TARGET_KEY,
  useAgentDetectionTargetForWorktree
} from './useAgentDetectionTarget'
import {
  getDetectionTargetIdentityForWorktree,
  readDetectedAgentsForTarget,
  readDetectedAgentsForWorktree
} from './agent-detection-target-inventory'

const platform = vi.hoisted((): { value: NodeJS.Platform } => ({ value: 'win32' }))
vi.mock('@/app-shell/platform/renderer-app-platform', () => ({
  getRendererAppPlatform: () => platform.value
}))

const WSL_WORKTREE = makeWorktree({
  id: `${TEST_REPO.id}::wsl`,
  repoId: TEST_REPO.id,
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
})
const HOST_WORKTREE = makeWorktree({
  id: `${TEST_REPO.id}::host`,
  repoId: TEST_REPO.id,
  path: 'C:\\repo'
})

function contextKeyFor(worktreeId: string): string {
  return localAgentInventoryContextKey(
    getLocalAgentPreflightContext(useAppStore.getState(), 'win32', {}, worktreeId)
  )
}

function seed(sharedList: 'host' | 'wsl'): void {
  useAppStore.setState({
    repos: [TEST_REPO],
    worktreesByRepo: { [TEST_REPO.id]: [WSL_WORKTREE, HOST_WORKTREE] },
    settings: getDefaultSettings('/synthetic'),
    activeWorktreeId: HOST_WORKTREE.id
  })
  const wslKey = contextKeyFor(WSL_WORKTREE.id)
  expect(wslKey).not.toBe(contextKeyFor(HOST_WORKTREE.id))
  useAppStore.setState({
    // The shared list holds whichever local context detected last.
    detectedAgentIds: sharedList === 'host' ? ['claude'] : ['codex'],
    localDetectedAgentIdsByContext: { host: ['claude'], [wslKey]: ['codex'] }
  })
}

function readThroughHook(worktreeId: string) {
  const { result } = renderHook(() => useAgentDetectionTargetForWorktree(worktreeId))
  return readDetectedAgentsForTarget(useAppStore.getState(), result.current!)
}

describe('local agent detection by runtime context', () => {
  beforeEach(() => {
    platform.value = 'win32'
  })

  it('a WSL-runtime workspace reads its own list after a Windows probe wrote the shared one', () => {
    seed('host')
    expect(readThroughHook(WSL_WORKTREE.id)).toEqual(['codex'])
    expect(readDetectedAgentsForWorktree(useAppStore.getState(), WSL_WORKTREE.id)).toEqual([
      'codex'
    ])
  })

  it('a Windows-host workspace reads its own list after a WSL probe wrote the shared one', () => {
    seed('wsl')
    expect(readThroughHook(HOST_WORKTREE.id)).toEqual(['claude'])
    expect(readDetectedAgentsForWorktree(useAppStore.getState(), HOST_WORKTREE.id)).toEqual([
      'claude'
    ])
  })

  it('keeps the bare local target when every local probe ran on the native host', () => {
    seed('host')
    useAppStore.setState({ localDetectedAgentIdsByContext: { host: ['claude'] } })
    expect(
      renderHook(() => useAgentDetectionTargetForWorktree(HOST_WORKTREE.id)).result.current
    ).toEqual({ kind: 'local' })
    platform.value = 'darwin'
    expect(
      renderHook(() => useAgentDetectionTargetForWorktree(WSL_WORKTREE.id)).result.current
    ).toEqual({ kind: AGENT_DETECTION_LOCAL_TARGET_KEY })
  })
})

it('keeps a Windows-host workspace launch identity when the first WSL context appears', () => {
  platform.value = 'win32'
  seed('host')
  useAppStore.setState({ localDetectedAgentIdsByContext: { host: ['claude'] } })
  const before = getDetectionTargetIdentityForWorktree(useAppStore.getState(), HOST_WORKTREE.id)
  useAppStore.setState({
    localDetectedAgentIdsByContext: { host: ['claude'], [contextKeyFor(WSL_WORKTREE.id)]: null }
  })
  expect(getDetectionTargetIdentityForWorktree(useAppStore.getState(), HOST_WORKTREE.id)).toBe(
    before
  )
})
