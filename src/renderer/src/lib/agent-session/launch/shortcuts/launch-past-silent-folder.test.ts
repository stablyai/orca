import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import type { AgentListReply } from '../../../../../../shared/rpc-contract/preflight/preflight-params'
import { resolveDefaultAgentForWorktreeNewTab } from './agent-tab-shortcuts'

const WORKTREE = 'repo::/src'
const initial = useAppStore.getState()

// Codex, the saved agent, is in a folder that never answered; Claude is in a healthy one.
const INCOMPLETE: AgentListReply = { agents: ['claude'], incomplete: true }
let completeScan = Promise.withResolvers<string[]>()
let completeScanAsked = Promise.withResolvers<void>()
const detectAgents = vi.fn((args?: { skipSilentFolders?: boolean }): Promise<AgentListReply> => {
  if (args?.skipSilentFolders) {
    return Promise.resolve(INCOMPLETE)
  }
  completeScanAsked.resolve()
  return completeScan.promise
})
const launchAgent = () => resolveDefaultAgentForWorktreeNewTab(useAppStore.getState, WORKTREE)

beforeEach(() => {
  completeScan = Promise.withResolvers()
  completeScanAsked = Promise.withResolvers()
  detectAgents.mockClear()
  vi.stubGlobal('window', { api: { preflight: { detectAgents } } })
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ defaultTuiAgent: 'codex' }),
    worktreesByRepo: { repo: [makeWorktree({ id: WORKTREE, repoId: 'repo', hostId: 'local' })] }
  })
})

afterEach(() => {
  useAppStore.getState().clearLocalDetectedAgents()
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

it('waits for the saved agent in a silent folder instead of launching another one', async () => {
  await useAppStore.getState().ensureDetectedAgents(WORKTREE)
  let picked: string | null | undefined
  const launch = launchAgent().then((agent) => (picked = agent))
  await completeScanAsked.promise
  expect(picked).toBeUndefined()

  completeScan.resolve(['claude', 'codex'])
  await launch
  expect(picked).toBe('codex')
  await expect(launchAgent()).resolves.toBe('codex')
  expect(detectAgents).toHaveBeenCalledTimes(2)
})

it('launches nothing when the silent folder cannot be checked', async () => {
  completeScan.reject(new Error('host went away'))
  await expect(launchAgent()).resolves.toBeNull()
})
