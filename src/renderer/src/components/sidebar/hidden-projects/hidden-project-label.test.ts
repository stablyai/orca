import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoDisplayLabelsByPath } from '../../../../../shared/repository/appearance/repo-display-labels'
import { hiddenProjectLabel } from './hidden-project-label'

const repo = (id: string, path: string, displayName: string): Repo => ({
  id,
  path,
  displayName,
  badgeColor: '',
  addedAt: 0
})

describe('hiddenProjectLabel', () => {
  it('keeps a hidden project distinguishable from its same-named twin, even a visible one', () => {
    const hidden = repo('a', '/work/java-services/merchant', 'merchant')
    const visible = repo('b', '/work/web-apps/merchant', 'merchant')
    const labels = getRepoDisplayLabelsByPath([hidden, visible])

    expect(hiddenProjectLabel(hidden, labels)).toBe('java-services/merchant')
    expect(hiddenProjectLabel(hidden, labels)).not.toBe(hiddenProjectLabel(visible, labels))
  })

  it('leaves a uniquely named project unchanged', () => {
    const unique = repo('a', '/work/merchant', 'merchant')
    expect(hiddenProjectLabel(unique, getRepoDisplayLabelsByPath([unique]))).toBe('merchant')
  })
})
