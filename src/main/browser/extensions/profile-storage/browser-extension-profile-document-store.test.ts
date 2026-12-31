import { chmod, mkdir, mkdtemp, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  BrowserExtensionProfileDocumentStore,
  BrowserExtensionStorageError
} from './browser-extension-profile-document-store'
import { BrowserExtensionProfileStateStore } from './browser-extension-profile-state-store'

const PROFILE = 'default'
const EXTENSION = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-extension-documents-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function savedFile(): Promise<string> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const file = entries.find((entry) => entry.isFile())
  return join(file?.parentPath ?? root, file?.name ?? 'missing')
}

it('retries an unreadable sync document before merging concurrent changes', async () => {
  const file = join(root, 'sync-storage', PROFILE, `${EXTENSION}.json`)
  const store = new BrowserExtensionProfileDocumentStore(root)
  const save = (changes: Record<string, unknown>) =>
    store.withSyncItems(PROFILE, EXTENSION, (items) =>
      store.write(PROFILE, EXTENSION, { ...items, ...changes })
    )

  // A directory fails the read even on Windows and when running as root.
  await mkdir(file, { recursive: true })
  await expect(save({ stale: true })).rejects.toThrow(BrowserExtensionStorageError)
  await rmdir(file)
  await writeFile(file, '{"theme":"dark"}')
  const updates = Promise.all([save({ page: 3 }), save({ zoom: 2 })])
  await Promise.all([updates, store.close()])
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ theme: 'dark', page: 3, zoom: 2 })
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps every extension’s granted permissions when they cannot be read for a moment',
  async () => {
    const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const grant = (store: BrowserExtensionProfileStateStore, id: string, permission: string) =>
      store.update(PROFILE, id, (state) => ({
        ...state,
        grantedPermissions: [...state.grantedPermissions, permission]
      }))
    const before = new BrowserExtensionProfileStateStore(root)
    grant(before, EXTENSION, 'tabs')
    grant(before, OTHER, 'history')
    await before.close()

    const afterRestart = new BrowserExtensionProfileStateStore(root)
    await chmod(await savedFile(), 0)
    expect(() => grant(afterRestart, EXTENSION, 'cookies')).toThrow()
    await afterRestart.flush()

    await chmod(await savedFile(), 0o600)
    grant(afterRestart, EXTENSION, 'cookies')
    await afterRestart.close()
    const reopened = new BrowserExtensionProfileStateStore(root)
    expect(reopened.readProfile(PROFILE)).toMatchObject({
      [EXTENSION]: { grantedPermissions: ['tabs', 'cookies'] },
      [OTHER]: { grantedPermissions: ['history'] }
    })
  }
)
