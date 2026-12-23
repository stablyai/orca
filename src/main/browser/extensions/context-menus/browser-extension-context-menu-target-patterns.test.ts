import { expect, it } from 'vitest'
import type { StoredContextMenuItem } from '../profile-storage/browser-extension-profile-state-store'
import { createContextMenuItem } from './browser-extension-context-menu-model'
import {
  contextMenuTargetForChecks,
  visibleContextMenuTree,
  type ContextMenuParamsLike
} from './browser-extension-context-menu-target'

const WATCH = 'https://video.example/watch?v=1'
const THUMBNAIL = 'https://cdn.example/t.jpg'

const ITEMS: [id: string, contexts: StoredContextMenuItem['contexts'], pattern: string][] = [
  ['link-video', ['link'], 'https://video.example/watch*'],
  ['link-other', ['link'], 'https://other.example/*'],
  ['image-cdn', ['image'], 'https://cdn.example/*'],
  ['image-other', ['image'], 'https://other.example/*'],
  ['link-image-cdn', ['link', 'image'], 'https://cdn.example/*'],
  ['selection-other', ['selection'], 'https://other.example/*'],
  ['all-other', ['all'], 'https://other.example/*']
]

function shown(params: ContextMenuParamsLike): string[] {
  const items = ITEMS.reduce<StoredContextMenuItem[]>(
    (created, [id, contexts, pattern]) =>
      createContextMenuItem(created, { id, title: id, contexts, targetUrlPatterns: [pattern] }),
    []
  )
  const target = contextMenuTargetForChecks(params, 'https://news.example/', false)
  return visibleContextMenuTree(items, target).map((item) => item.title)
}

// The link and image rows are what Chrome 158 shows for these items.
it('checks targetUrlPatterns against the URL of the context that matched, as Chrome does', () => {
  expect(shown({ linkURL: WATCH, srcURL: THUMBNAIL, mediaType: 'image' })).toEqual([
    'link-video',
    'image-cdn',
    'link-image-cdn',
    'all-other'
  ])
  expect(shown({ linkURL: WATCH })).toEqual(['link-video', 'all-other'])
  expect(shown({ srcURL: THUMBNAIL, mediaType: 'image' })).toEqual([
    'image-cdn',
    'link-image-cdn',
    'all-other'
  ])
  expect(shown({ linkURL: WATCH, selectionText: 'watch' })).toEqual([
    'link-video',
    'selection-other',
    'all-other'
  ])
})
