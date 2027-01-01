import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultVoiceSettings,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId } from '#shared/worktree/id'
import { clearWorkspaceDictationVocabularyCache } from '../../speech/workspace-dictation-vocabulary-service'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeDictationVocabularyController } from './runtime-dictation-vocabulary-controller'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  clearWorkspaceDictationVocabularyCache()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('RuntimeDictationVocabularyController', () => {
  it('resolves the active worktree when worktree selector is omitted and works with speech disabled', async () => {
    const wtPath = await createTempDir('orca-rpc-vocab-')
    await writeFile(join(wtPath, 'audio.ts'), 'export const PitchLimit = 5\n')
    const repo: Repo = {
      id: 'repo-opt-in',
      path: wtPath,
      displayName: 'Opt-In Repo',
      badgeColor: '#000000',
      addedAt: 1,
      dictationVocabularySharing: true
    }
    const worktreeId = composeWorktreeId(repo.id, wtPath)
    const store = partialRuntimeStore({
      getSettings: () => ({ voice: { ...getDefaultVoiceSettings(), enabled: false } }),
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({ ...getDefaultWorkspaceSession(), activeWorktreeId: worktreeId })
    })
    const controller = new RuntimeDictationVocabularyController({
      getStore: () => store,
      resolveWorkspaceSelector: vi.fn(),
      resolveWorkspacePath: async () => wtPath,
      getWorkspaceSessionForWorktree: () => ({
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: worktreeId
      }),
      readConversationTexts: () => []
    })

    const result = await controller.getVocabulary({ limit: 25 })
    expect(result.shared).toBe(true)
    expect(result.worktreeId).toBe(worktreeId)
    expect(result.repoId).toBe(repo.id)
    expect(result.entries).toEqual([
      { term: 'PitchLimit', aliases: ['pitch limit'], source: 'workspace' }
    ])
  })

  it('fails closed when an explicit worktree belongs to a repository without opt-in sharing', async () => {
    const wtPath = await createTempDir('orca-rpc-vocab-off-')
    await writeFile(join(wtPath, 'audio.ts'), 'export const SecretPitchLimit = 5\n')
    const repo: Repo = {
      id: 'repo-off',
      path: wtPath,
      displayName: 'Private Repo',
      badgeColor: '#000000',
      addedAt: 1
    }
    const worktreeId = composeWorktreeId(repo.id, wtPath)
    const store = partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getWorkspaceSession: () => ({ ...getDefaultWorkspaceSession(), activeWorktreeId: null })
    })
    const resolveWorkspaceSelector = vi.fn().mockResolvedValue({
      id: worktreeId,
      path: wtPath
    })
    const controller = new RuntimeDictationVocabularyController({
      getStore: () => store,
      resolveWorkspaceSelector,
      resolveWorkspacePath: async () => wtPath,
      getWorkspaceSessionForWorktree: () => null,
      readConversationTexts: () => []
    })

    const result = await controller.getVocabulary({ worktree: 'branch:main' })
    expect(resolveWorkspaceSelector).toHaveBeenCalledWith('branch:main', { matchFolders: true })
    expect(result.shared).toBe(false)
    expect(result.entries).toEqual([])
  })
})
