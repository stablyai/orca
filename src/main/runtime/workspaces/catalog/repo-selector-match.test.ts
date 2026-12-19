import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { pickRepoSelectorMatch } from './repo-selector-match'

const repo = (id: string, path: string, hiddenAt?: number): Repo => ({
  id,
  path,
  displayName: 'dw-store',
  badgeColor: '#000',
  addedAt: 1,
  ...(hiddenAt === undefined ? {} : { hiddenAt })
})

describe('pickRepoSelectorMatch', () => {
  const visible = repo('r-visible', '/src/dw-store')
  const hidden = repo('r-hidden', '/old/dw-store', 5)

  it('picks the listed copy over a hidden one by default, and the hidden one for unhide', () => {
    expect(pickRepoSelectorMatch('name:dw-store', () => [hidden, visible]).id).toBe('r-visible')
    expect(pickRepoSelectorMatch('name:dw-store', () => [visible, hidden], 'hidden').id).toBe(
      'r-hidden'
    )
  })

  it('names every candidate when it cannot pick one', () => {
    let error: unknown
    try {
      pickRepoSelectorMatch('name:dw-store', () => [visible, hidden], 'none')
    } catch (caught) {
      error = caught
    }
    expect(error).toMatchObject({
      code: 'selector_ambiguous',
      message:
        'More than one repo matches "name:dw-store":\n' +
        '  id:r-visible  path:/src/dw-store  host=local\n' +
        '  id:r-hidden  path:/old/dw-store  host=local  (hidden)',
      data: {
        selector: 'name:dw-store',
        repos: [
          { id: 'r-visible', path: '/src/dw-store', hostId: 'local', hidden: false },
          { id: 'r-hidden', path: '/old/dw-store', hostId: 'local', hidden: true }
        ]
      }
    })
  })
})
