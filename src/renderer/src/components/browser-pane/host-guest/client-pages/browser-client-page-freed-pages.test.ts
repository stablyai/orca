import { expect, it } from 'vitest'
import {
  FREED_METADATA_REVISION_LIMIT,
  keepFreedBrowserClientPageRevision,
  takeFreedBrowserClientPageRevision
} from './browser-client-page-freed-pages'

function retire(id: string, metadataRevision: number): void {
  keepFreedBrowserClientPageRevision({
    key: `key-${id}`,
    identity: { partition: 'persist:orca-browser', browserPageId: id, pageHostGeneration: 1 },
    metadataRevision
  })
}

it('keeps only the most recently retired pages’ revisions', () => {
  retire('oldest', 7)
  retire('refreshed', 3)
  for (let i = 0; i < FREED_METADATA_REVISION_LIMIT - 2; i++) {
    retire(`closed-${i}`, 1)
  }
  // Retiring again moves a page to the newest end, so later entries evict the oldest and then closed-0.
  retire('refreshed', 4)
  retire('newest', 9)
  retire('extra', 1)
  expect(takeFreedBrowserClientPageRevision('key-oldest')).toBe(0)
  expect(takeFreedBrowserClientPageRevision('key-refreshed')).toBe(4)
  expect(takeFreedBrowserClientPageRevision('key-newest')).toBe(9)
  expect(takeFreedBrowserClientPageRevision('key-closed-0')).toBe(0)
})
