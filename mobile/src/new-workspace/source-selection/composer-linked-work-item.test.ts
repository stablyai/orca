import { expect, it } from 'vitest'
import { resolveComposerCreateSelection } from './composer-linked-work-item'

it.each([
  { name: 'Fix the header', branchCreateIntent: false },
  { name: 'initial-branch', branchCreateIntent: true }
])('keeps the explicit branch name when starting from "$name"', ({ name, branchCreateIntent }) => {
  const selection = resolveComposerCreateSelection({
    linkedWorkItem: null,
    base: { branchNameOverride: 'fix/header' },
    branch: null,
    reuseEligibleBranch: null,
    reuseSelectedBranch: false,
    branchCreateIntent,
    name
  })

  expect(selection).toEqual({ kind: 'new-branch', branchName: 'fix/header' })
})
