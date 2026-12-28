// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { ensureWebRuntimeWorktreeTerminalAfterWake } from '../../hosted-terminals/restoration/web-runtime-worktree-terminal-after-wake'
import { createWebRuntimeSessionTerminal } from '../../hosted-terminals/creation/web-runtime-terminal-creation'
import { createWebWorkspaceSessionApi } from '../../../web/preload-api/workspaces/web-workspace-session-api'
import {
  ENV,
  makeSnapshot,
  resetWebSessionTabsSyncTestState,
  WT
} from '../testing/web-session-tabs-sync.test-fixture'
import { decideWebSessionTabsSnapshot } from '../tracking/tracking-decisions'
import { createInitialTerminalSeeder } from './initial-terminal-seeder'

vi.mock('../../hosted-terminals/creation/web-runtime-terminal-creation', () => ({
  createWebRuntimeSessionTerminal: vi.fn(async () => ({ status: 'created' }))
}))

beforeEach(async () => {
  resetWebSessionTabsSyncTestState()
  vi.mocked(createWebRuntimeSessionTerminal).mockClear()
  const { session } = createWebWorkspaceSessionApi()
  await session!.set!({ ...getDefaultWorkspaceSession(), tabsByWorktree: { [WT]: [] } })
  useAppStore.setState({
    worktreesByRepo: { repo: [makeWorktree({ id: WT, repoId: 'repo', path: '/worktree' })] }
  })
  useAppStore.getState().hydrateWorkspaceSession(await session!.get!())
})

const reopen = (startup?: { command: string }): boolean =>
  ensureWebRuntimeWorktreeTerminalAfterWake(WT, { runtimeEnvironmentId: ENV, startup })

it.each([
  { emptied: 'not known to be emptied by the user', emptiedByUser: undefined, seeds: true },
  { emptied: 'emptied by the user', emptiedByUser: true as const, seeds: false }
])('a workspace $emptied: opening it seeds a terminal = $seeds', ({ emptiedByUser, seeds }) => {
  const frame = makeSnapshot([], { emptiedByUser })

  const seeder = createInitialTerminalSeeder(ENV, WT)
  expect(seeder.decide({ ...frame, type: 'snapshot' }, true)).toBe(seeds)

  // The all-workspaces stream answers first, so the click itself decides.
  decideWebSessionTabsSnapshot(frame, ENV)
  expect(reopen()).toBe(seeds)
  expect(createWebRuntimeSessionTerminal).toHaveBeenCalledTimes(seeds ? 1 : 0)
})

it('still runs a startup command in a workspace the user emptied', () => {
  decideWebSessionTabsSnapshot(makeSnapshot([], { emptiedByUser: true }), ENV)
  expect(reopen({ command: 'pnpm dev' })).toBe(true)
})
