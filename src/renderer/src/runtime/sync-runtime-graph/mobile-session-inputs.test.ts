import { afterEach, describe, expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../native-chat/local-sessions/local-structured-session-owner'
import {
  clearHostSessionTabIdMappings,
  recordHostSessionTabIdMapping
} from '../web-session-tabs-sync/identity/tracking-mappings'
import { buildMobileSessionWorktreeInputs, getOpenFileIndexes } from './mobile-session-inputs'

const WORKTREE_ID = `${TEST_REPO.id}::/wt-1`

afterEach(() => {
  clearHostSessionTabIdMappings(LOCAL_STRUCTURED_SESSION_OWNER, WORKTREE_ID)
})

describe('buildMobileSessionWorktreeInputs', () => {
  it('reads a local workspace chat tab mapping from the local structured session owner', () => {
    const store = createTestStore()
    seedStore(store, {
      repos: [TEST_REPO],
      worktreesByRepo: {
        [TEST_REPO.id]: [makeWorktree({ id: WORKTREE_ID, repoId: TEST_REPO.id, path: '/wt-1' })]
      }
    })
    recordHostSessionTabIdMapping(
      {
        environmentId: LOCAL_STRUCTURED_SESSION_OWNER,
        worktreeId: WORKTREE_ID,
        tabId: 'structured-agent-session-S'
      },
      'agent-chat-tab-v1-reopened'
    )
    const state = store.getState()

    const inputs = buildMobileSessionWorktreeInputs(
      state,
      WORKTREE_ID,
      {
        browserTabsByWorktree: {},
        openFileIndexes: getOpenFileIndexes(state.openFiles),
        editorDraftVersionByFileId: new Map(),
        generatedTitlesEnabled: false,
        terminalTheme: { mode: 'dark', theme: { background: '#000', foreground: '#fff' } }
      },
      new Set()
    )

    expect(inputs.hostTabIds.get('structured-agent-session-S')).toBe('agent-chat-tab-v1-reopened')
  })
})
