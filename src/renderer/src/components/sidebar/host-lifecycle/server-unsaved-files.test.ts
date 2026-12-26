import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { listServerUnsavedFiles } from './server-unsaved-files'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('counts what this window holds of the server and of the WSL hosts reached through it', async () => {
  vi.stubGlobal('window', {
    api: { session: { listUnsavedServerFiles: async () => [] } },
    dispatchEvent: () => true
  })
  const held = (worktreeId: string, runtimeEnvironmentId: string) => ({
    [worktreeId]: [
      {
        filePath: '/w/a.txt',
        relativePath: 'a.txt',
        worktreeId,
        language: 'plaintext',
        runtimeEnvironmentId,
        dirtyDraftContent: 'typed'
      }
    ]
  })
  useAppStore.setState({
    strandedEditorDrafts: {
      ...held('server::/w', 'desk'),
      ...held('wsl::/w', 'relayed-wsl:desk:wsl%3AUbuntu'),
      ...held('other::/w', 'relayed-wsl:laptop:wsl%3AUbuntu')
    }
  })
  expect((await listServerUnsavedFiles('desk')).files).toEqual(
    new Set([
      pureClientDraftTabKey('server::/w', '/w/a.txt'),
      pureClientDraftTabKey('wsl::/w', '/w/a.txt')
    ])
  )
})
