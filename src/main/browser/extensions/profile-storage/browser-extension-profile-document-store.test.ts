import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  BrowserExtensionProfileDocumentStore,
  BrowserExtensionStorageError
} from './browser-extension-profile-document-store'

it('retries an unreadable sync document before merging concurrent changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-extension-documents-'))
  const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const file = join(root, 'sync-storage', 'default', `${id}.json`)
  const store = new BrowserExtensionProfileDocumentStore(root)
  const save = (changes: Record<string, unknown>) =>
    store.withSyncItems('default', id, (items) =>
      store.write('default', id, { ...items, ...changes })
    )

  try {
    // A directory fails the read even on Windows and when running as root.
    await mkdir(file, { recursive: true })
    await expect(save({ stale: true })).rejects.toThrow(BrowserExtensionStorageError)
    await rmdir(file)
    await writeFile(file, '{"theme":"dark"}')
    const updates = Promise.all([save({ page: 3 }), save({ zoom: 2 })])
    await Promise.all([updates, store.close()])
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ theme: 'dark', page: 3, zoom: 2 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
