import { expect, it } from 'vitest'
import { portsTargetWorktreePath } from './ports-target-path'

it('uses the Task Folder root for a git-anchored workspace port target', () => {
  expect(
    portsTargetWorktreePath({
      taskFolderRoot: '/tasks/fix-login',
      git: { path: '/tasks/fix-login/web' }
    })
  ).toBe('/tasks/fix-login')
})

it('falls back to the anchor checkout when no Task Folder root exists', () => {
  expect(portsTargetWorktreePath({ git: { path: '/repo/app' } })).toBe('/repo/app')
})
