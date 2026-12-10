import { expect, it } from 'vitest'
import { resolveLinkOpenSidePlacement } from './adjacent-link-open-group'

const lonePane = {
  layout: { type: 'leaf', groupId: 'a' } as const,
  groups: [{ id: 'a', activeTabId: 'tab-a' }],
  sourceGroupId: 'a'
}

it('splits beside a lone source pane by default', () => {
  expect(resolveLinkOpenSidePlacement(lonePane)).toEqual({
    split: { sourceGroupId: 'a', splitDirection: 'right', activate: false }
  })
})

it('opens a tab in the lone source pane instead of splitting when splits are off', () => {
  expect(resolveLinkOpenSidePlacement({ ...lonePane, allowSplit: false })).toEqual({ groupId: 'a' })
})
