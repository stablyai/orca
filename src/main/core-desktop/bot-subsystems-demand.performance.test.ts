import { it, expect, vi } from 'vitest'
import { MetadataLineageOperations } from '../persistence/loading-store/workspace-lineage/metadata-lineage-operations'
import { profileUsesBotSubsystems } from './bot-subsystems-demand'

const auth = vi.hoisted(() => ({ signedIn: false }))
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveOrcaProfileAccount: () => (auth.signedIn ? {} : null)
}))
vi.mock('../imessage/imessage-switch', () => ({ imessageConnectorOn: () => false }))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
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
    const worktreeMeta = {}
    for (let i = 0; i < 500; i++) {
      Object.defineProperty(worktreeMeta, `repo::${i}`, {
        enumerable: true,
        get() {
          reads++
          return {}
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
    for (const mode of ['empty', 'signed', 'linked', 'bot']) {
      auth.signedIn = mode === 'signed'
      reads = 0
      if (mode === 'linked') {
        Object.assign(worktreeMeta, { linked: { externalConversations: [{}] } })
      }
      if (mode === 'bot') {
        Object.assign(store, { getBots: () => [{}] })
      }
      expect(await profileUsesBotSubsystems(stub(store))).toBe(mode !== 'empty')
      if (mode !== 'linked') {
        expect(reads).toBe(mode === 'empty' ? 500 : 0)
      }
    }
  }
})
