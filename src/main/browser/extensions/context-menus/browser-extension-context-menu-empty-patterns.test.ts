import { expect, it } from 'vitest'
import {
  createContextMenuItem,
  updateContextMenuItem
} from './browser-extension-context-menu-model'
import {
  contextMenuTargetForChecks,
  visibleContextMenuTree
} from './browser-extension-context-menu-target'

it('treats an empty URL pattern list as no restriction, as Chrome does', () => {
  const linkTarget = contextMenuTargetForChecks(
    { linkURL: 'https://video.example/watch?v=1' },
    'https://news.example/front',
    false
  )
  const created = createContextMenuItem([], {
    id: 'open',
    title: 'Open',
    contexts: ['link'],
    documentUrlPatterns: [],
    targetUrlPatterns: []
  })
  expect(visibleContextMenuTree(created, linkTarget)).toHaveLength(1)

  const restricted = updateContextMenuItem(created, 'open', {
    documentUrlPatterns: ['https://docs.example/*']
  })
  expect(visibleContextMenuTree(restricted, linkTarget)).toHaveLength(0)
  const cleared = updateContextMenuItem(restricted, 'open', { documentUrlPatterns: [] })
  expect(visibleContextMenuTree(cleared, linkTarget)).toHaveLength(1)
})
