import { expect, it } from 'vitest'
import { findWorkspaceShowingFile } from './plugin-view-editor-workspace'

it('prefers a nested WSL workspace even when its share alias is shorter', () => {
  const workspaces = [
    { id: 'parent', path: '//wsl.localhost/Ubuntu/home/u' },
    { id: 'child', path: '//wsl$/Ubuntu/home/u/Repo' }
  ]
  const file = '//wsl$/Ubuntu/home/u/Repo/src/App.ts'
  expect(findWorkspaceShowingFile(workspaces, [file], 'child')).toMatchObject({
    worktreeId: 'child',
    relativePath: 'src/App.ts'
  })
})
