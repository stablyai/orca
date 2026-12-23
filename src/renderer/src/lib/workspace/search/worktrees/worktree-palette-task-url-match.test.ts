import { expect, it } from 'vitest'
import { parseCmdJTaskSourceUrl } from './worktree-palette-task-url-match'

it('reads a GitHub link pasted without a scheme, which the create action also treats as a link', () => {
  expect(parseCmdJTaskSourceUrl('github.com/acme/app/pull/12')).toEqual({
    provider: 'github',
    link: {
      slug: { owner: 'acme', repo: 'app', host: 'github.com' },
      type: 'pr',
      number: 12
    }
  })
  expect(parseCmdJTaskSourceUrl('acme/app/pull/12')).toBeNull()
})
