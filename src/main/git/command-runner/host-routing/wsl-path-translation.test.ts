import { expect, it } from 'vitest'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { translateWorktreePath } from '../../worktrees/catalog/worktree-path-comparison'
import { translateWslOutputPath } from './wsl-path-translation'

// Windows Git lists `C:/…`; WSL Git's `/mnt/c/…` must translate to the same spelling (#57602).
it('translates a WSL drive path to the forward-slash spelling Windows Git lists', () => {
  expect(
    translateWslOutputPath('/mnt/c/Users/dev/task', 'C:\\Users\\dev\\repo', { wslDistro: 'Ubuntu' })
  ).toBe('C:/Users/dev/task')
})

it('gives a WSL listing and a Windows listing of one checkout the same worktree id', () => {
  const fromWsl = translateWorktreePath('/mnt/c/Users/dev/task', 'C:\\Users\\dev\\repo', {
    wslDistro: 'Ubuntu'
  })
  const fromWindowsGit = 'C:/Users/dev/task'
  expect(composeWorktreeId('repo-1', fromWsl)).toBe(composeWorktreeId('repo-1', fromWindowsGit))
})
