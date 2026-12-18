// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import { makeFolderWorkspace } from '../../../store/folder-workspaces/folder-workspace.test-fixture'
import { FolderWorkspaceNestedReposSection } from './FolderWorkspaceNestedReposSection'

// Reads the page as a commit leaves it, before the section's effects run.
function FirstCommit({ id, seen }: { id: string; seen: string[] }): null {
  useLayoutEffect(() => {
    seen.push(document.body.textContent ?? '')
  }, [id, seen])
  return null
}

function snapshot(root: string, repoName: string): MultiRepoWorkspaceStatusSnapshot {
  return {
    workspaceRoot: root,
    totalChangedFiles: 0,
    scannedAt: 0,
    repositories: [
      {
        rootPath: `${root}/${repoName}`,
        relativePath: repoName,
        displayName: repoName,
        branch: 'main',
        upstream: null,
        ahead: 0,
        behind: 0,
        changes: []
      }
    ]
  }
}

afterEach(() => cleanup())

// Each scan waits until the test answers it; `answer` resolves the latest scan of that folder.
function fakeScans() {
  const pending = new Map<string, (value: MultiRepoWorkspaceStatusSnapshot) => void>()
  Object.assign(window, {
    api: {
      projects: {
        getMultiRepoStatus: ({ workspaceRoot }: { workspaceRoot: string }) =>
          new Promise<MultiRepoWorkspaceStatusSnapshot>((resolve) => {
            pending.set(workspaceRoot, resolve)
          })
      }
    }
  })
  return async (folderPath: string, repoName: string) => {
    await act(async () => {
      pending.get(folderPath)?.(snapshot(folderPath, repoName))
    })
  }
}

describe('FolderWorkspaceNestedReposSection', () => {
  it('keeps the current folder repos when the previous folder answers last', async () => {
    const answer = fakeScans()
    const a = makeFolderWorkspace({ id: 'folder-a', folderPath: '/work/big-folder-a' })
    const b = makeFolderWorkspace({ id: 'folder-b', folderPath: '/work/small-folder-b' })
    const view = render(<FolderWorkspaceNestedReposSection folderWorkspace={a} refreshTick={0} />)
    view.rerender(<FolderWorkspaceNestedReposSection folderWorkspace={b} refreshTick={0} />)

    // B's small scan answers first, then A's slow scan finishes.
    await answer(b.folderPath, 'repo-of-b')
    await answer(a.folderPath, 'repo-of-a')

    expect(view.container.textContent).toContain('repo-of-b')
    expect(view.container.textContent).not.toContain('repo-of-a')
  })

  it('does not show the previous folder list while the new folder is still scanning', async () => {
    const answer = fakeScans()
    const a = makeFolderWorkspace({ id: 'folder-a', folderPath: '/work/folder-a' })
    const b = makeFolderWorkspace({ id: 'folder-b', folderPath: '/work/folder-b' })
    const view = render(<FolderWorkspaceNestedReposSection folderWorkspace={a} refreshTick={0} />)
    await answer(a.folderPath, 'repo-of-a')
    expect(view.container.textContent).toContain('repo-of-a')

    view.rerender(<FolderWorkspaceNestedReposSection folderWorkspace={b} refreshTick={0} />)

    expect(view.container.textContent).not.toContain('repo-of-a')
    await answer(b.folderPath, 'repo-of-b')
    expect(view.container.textContent).toContain('repo-of-b')
  })

  it('never shows the local list for a remote workspace at the same path', async () => {
    const answer = fakeScans()
    const local = makeFolderWorkspace({ id: 'folder-local', folderPath: '/work/project' })
    const remote = makeFolderWorkspace({
      id: 'folder-ssh',
      folderPath: '/work/project',
      connectionId: 'ssh-1'
    })
    const seen: string[] = []
    const view = render(
      <>
        <FolderWorkspaceNestedReposSection folderWorkspace={local} refreshTick={0} />
        <FirstCommit id={local.id} seen={seen} />
      </>
    )
    await answer(local.folderPath, 'local-repo')
    expect(view.container.textContent).toContain('local-repo')

    view.rerender(
      <>
        <FolderWorkspaceNestedReposSection folderWorkspace={remote} refreshTick={0} />
        <FirstCommit id={remote.id} seen={seen} />
      </>
    )

    expect(seen.at(-1)).not.toContain('local-repo')
    expect(view.container.textContent).not.toContain('local-repo')
  })

  it('shows one folder and updates it on refresh', async () => {
    const answer = fakeScans()
    const a = makeFolderWorkspace({ id: 'folder-a', folderPath: '/work/folder-a' })
    const view = render(<FolderWorkspaceNestedReposSection folderWorkspace={a} refreshTick={0} />)
    await answer(a.folderPath, 'first-repo')
    expect(view.container.textContent).toContain('first-repo')

    view.rerender(<FolderWorkspaceNestedReposSection folderWorkspace={a} refreshTick={1} />)
    // The current list stays while the refresh runs.
    expect(view.container.textContent).toContain('first-repo')
    await answer(a.folderPath, 'second-repo')

    expect(view.container.textContent).toContain('second-repo')
    expect(view.container.textContent).not.toContain('first-repo')
  })
})
