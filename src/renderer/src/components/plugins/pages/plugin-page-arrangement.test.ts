import { describe, expect, it } from 'vitest'
import { mergeActivityOrder } from '@/components/right-sidebar/activity-bar/activity-bar-arrangement'
import {
  arrangePluginPages,
  dropPluginPageAt,
  movePluginPageIntoMore,
  movePluginPageOutOfMore,
  pluginPageLayout,
  stepPluginPage,
  visiblePluginPages
} from './plugin-page-arrangement'

// Five slots: the open page `j` belongs last in More and only borrows the fifth.
const order = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']
const borrowed = pluginPageLayout(order, visiblePluginPages(order, 5, 'j'), 'j')
const save = (id: string, move: Parameters<typeof arrangePluginPages>[3]): string | undefined =>
  arrangePluginPages(order, borrowed, id, move)?.join('')

describe('plugin page order while the open page borrows a slot', () => {
  it('saves exactly the order the person sees, and never moves the open page itself', () => {
    expect(borrowed.visible.join('')).toBe('abcdj')
    expect(save('f', movePluginPageOutOfMore(borrowed, 'f'))).toBe('abcfdeghij')
    expect(save('b', movePluginPageIntoMore(borrowed, 'b'))).toBe('acdebfghij')
    expect(save('d', stepPluginPage(borrowed, 'd', 1))).toBe('abcedfghij')
    expect(save('a', dropPluginPageAt(borrowed, 'a', 5))).toBe('bcdaefghij')
    expect(save('j', dropPluginPageAt(borrowed, 'j', 0))).toBe('jabcdefghi')
  })

  it('keeps a page whose plugin is off in its saved place', () => {
    expect(mergeActivityOrder(['a', 'search', 'b', 'c'], ['c', 'a'])).toEqual([
      'c',
      'search',
      'b',
      'a'
    ])
  })

  it('saves nothing for a refused or unchanged move, or when the pages changed meanwhile', () => {
    expect(movePluginPageIntoMore(borrowed, 'j')).toBeNull()
    expect(save('b', dropPluginPageAt(borrowed, 'b', 2))).toBeUndefined()
    expect(
      arrangePluginPages(['a', 'b'], borrowed, 'f', movePluginPageOutOfMore(borrowed, 'f'))
    ).toBeNull()
  })
})
