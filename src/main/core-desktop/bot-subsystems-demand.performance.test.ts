import { it, expect, vi } from 'vitest'
import { MetadataLineageOperations } from '../persistence/loading-store/workspace-lineage/metadata-lineage-operations'
import { composeWorktreeHostIdentity } from '../../shared/worktree/host-qualified-identity'
import { hasWorktreeConversationLinks } from '../persistence/loading-store/worktree-metadata/worktree-host-meta-projection'
import { profileUsesBotSubsystems } from './bot-subsystems-demand'

const auth = vi.hoisted(() => ({ signedIn: false }))
vi.mock('../topo-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveTopoProfileAccount: () => (auth.signedIn ? {} : null)
}))
vi.mock('../imessage/imessage-switch', () => ({ imessageConnectorOn: () => false }))
vi.mock('../topo-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/missing-profile-29967'
}))
vi.mock('../google/google-trigger-state-path', () => ({
  googleTriggerStatePath: () => '/missing-profile-29967/google'
}))

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup only reads metadata and repo host fields and never writes or schedules saves.
  return value as T
}

it('bounds startup metadata reads independently of host count', async () => {
  for (const hosts of [1, 20]) {
    let reads = 0
    let dense = false
    let linkAt = -1
    let hostId = 'local'
    const worktreeMeta = {}
    for (let i = 0; i < 500; i++) {
      Object.defineProperty(worktreeMeta, `repo::${i}`, {
        enumerable: true,
        get() {
          reads++
          return dense || i === linkAt ? { hostId, externalConversations: [{}] } : {}
        }
      })
    }
    const store = Object.assign(
      new MetadataLineageOperations(stub({ state: { worktreeMeta } }), stub({}), stub({})),
      {
        getBots: () => [],
        listAutomations: () => [],
        listAutomationRuns: () => [],
        getFolderWorkspaces: () => [],
        getRepos: () => Array.from({ length: hosts - 1 }, (_, i) => ({ connectionId: String(i) }))
      }
    )
    const demand = async (expected: boolean, budget: number): Promise<void> => {
      reads = 0
      expect(await profileUsesBotSubsystems(stub(store))).toBe(expected)
      expect(reads).toBeLessThanOrEqual(budget)
    }
    await demand(false, 500)
    auth.signedIn = true
    await demand(true, 0)
    auth.signedIn = false
    for (linkAt of [0, 499]) {
      hostId = 'local'
      await demand(true, 500)
      hostId = 'ssh:18'
      await demand(hosts === 20, 500)
    }
    dense = true
    hostId = 'local'
    await demand(true, 1)
    hostId = 'ssh:18'
    await demand(hosts === 20, hosts === 20 ? 1 : 500)
    dense = false
    linkAt = -1
    Object.assign(store, { getBots: () => [{}] })
    await demand(true, 0)
  }
})

it('respects alias winners without hiding a hostless link on other hosts', () => {
  const linked = { externalConversations: [{}] }
  const alias = composeWorktreeHostIdentity('local', 'workspace')
  const state = {
    worktreeMeta: { workspace: linked },
    worktreeIdentityAliases: { [alias]: ['older', 'newer'] },
    worktreeMetaByIdentity: { older: linked, newer: { lastActivityAt: 10 } }
  }
  expect(hasWorktreeConversationLinks(stub(state), () => new Set(['local']))).toBe(false)
  expect(hasWorktreeConversationLinks(stub(state), () => new Set(['local', 'ssh:18']))).toBe(true)
  state.worktreeIdentityAliases[alias] = ['older']
  expect(
    hasWorktreeConversationLinks(stub({ ...state, worktreeMeta: {} }), () => new Set(['local']))
  ).toBe(true)
})
