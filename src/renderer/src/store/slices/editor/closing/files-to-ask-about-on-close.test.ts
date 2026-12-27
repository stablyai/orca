// @vitest-environment happy-dom
// Not asking about a text that is saved nowhere loses it at quit.
import { afterEach, expect, it, vi } from 'vitest'
import { windowAcknowledgedSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import { useAppStore } from '@/store/index'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { filesToAskAboutOnClose } from './files-to-ask-about-on-close'

const kept = 'repo::/away'

afterEach(() => {
  windowAcknowledgedSessionEntries.forget()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function asked(name: string, extra: Partial<OpenFile> = {}, savedText = 'typed'): number {
  const filePath = `/away/${name}`
  const file: OpenFile = {
    id: filePath,
    filePath,
    relativePath: name,
    worktreeId: kept,
    language: 'plaintext',
    mode: 'edit',
    isDirty: true,
    ...extra
  }
  windowAcknowledgedSessionEntries.seed('local', {
    openFilesByWorktree: {
      [kept]: [
        {
          filePath,
          relativePath: name,
          worktreeId: kept,
          language: 'plaintext',
          dirtyDraftContent: savedText
        }
      ]
    }
  })
  useAppStore.setState({
    openFiles: [file],
    editorDrafts: { [filePath]: 'typed' },
    detectedWorktreesByRepo: {
      repo: {
        repoId: 'repo',
        authoritative: true,
        source: 'git',
        worktrees: [],
        keptWorktreeIds: [kept],
        keptWorktreeIdsByHost: { local: [kept] }
      }
    }
  })
  return filesToAskAboutOnClose(useAppStore.getState()).length
}

it('skips only a text of a kept worktree that the saved session holds', () => {
  expect(asked('a.txt')).toBe(0)
  // The final snapshot of a quit forgets what main holds.
  windowAcknowledgedSessionEntries.forget()
  expect(filesToAskAboutOnClose(useAppStore.getState())).toHaveLength(0)
  useAppStore.setState({ editorDrafts: { '/away/a.txt': 'typed more' } })
  expect(filesToAskAboutOnClose(useAppStore.getState())).toHaveLength(1)

  asked('dropped.txt', {}, 'other')
  windowAcknowledgedSessionEntries.seed('local', {
    openFilesByWorktree: {
      [kept]: [
        {
          filePath: '/away/dropped.txt',
          relativePath: 'dropped.txt',
          worktreeId: kept,
          language: 'plaintext',
          dirtyDraftContent: 'typed'
        }
      ]
    }
  })
  windowAcknowledgedSessionEntries.forgetEntries('local', { openFilesByWorktree: [kept] })
  expect(filesToAskAboutOnClose(useAppStore.getState())).toHaveLength(1)

  expect(asked('older.txt', {}, 'typ')).toBe(1)
  // Saved once, then another text was saved over it.
  expect(asked('again.txt')).toBe(0)
  expect(asked('again.txt', {}, 'other')).toBe(1)
  expect(asked('diff.txt', { mode: 'diff', diffSource: 'unstaged' })).toBe(1)
  expect(asked('server.txt', { runtimeEnvironmentId: 'env' })).toBe(1)
  expect(asked('listed.txt', { worktreeId: 'repo::/listed' })).toBe(1)

  // Another host with the same project: its workspace has this id too.
  expect(asked('two-hosts.txt')).toBe(0)
  useAppStore.setState({
    repos: [
      { ...TEST_REPO, id: 'repo' },
      { ...TEST_REPO, id: 'repo', executionHostId: 'ssh:box' }
    ]
  })
  expect(filesToAskAboutOnClose(useAppStore.getState())).toHaveLength(1)
  useAppStore.setState({
    repos: [],
    worktreesByRepo: {
      repo: [makeWorktree({ id: kept, repoId: 'repo', path: '/away', hostId: 'ssh:box' })]
    }
  })
  expect(filesToAskAboutOnClose(useAppStore.getState())).toHaveLength(1)
  useAppStore.setState({ worktreesByRepo: {} })
  expect(filesToAskAboutOnClose(useAppStore.getState())).toHaveLength(0)
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  expect(asked('browser.txt')).toBe(1)
})
