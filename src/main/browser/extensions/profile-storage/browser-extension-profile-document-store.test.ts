import { chmod, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { BrowserExtensionProfileDocumentStore } from './browser-extension-profile-document-store'

const PROFILE = 'default'
const EXTENSION = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const SAVED = { theme: 'dark', blockedSites: ['ads.example'] }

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

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps an extension’s saved items when they cannot be read for a moment',
  async () => {
    const before = new BrowserExtensionProfileDocumentStore(root)
    before.write(PROFILE, EXTENSION, SAVED)
    await before.close()

    const afterRestart = new BrowserExtensionProfileDocumentStore(root)
    await chmod(await savedFile(), 0)
    const save = () => {
      const items = afterRestart.read(PROFILE, EXTENSION)
      afterRestart.write(PROFILE, EXTENSION, { ...items, lastOpened: 1 })
    }
    expect(save).toThrow('EACCES')
    await afterRestart.flush()

    await chmod(await savedFile(), 0o600)
    save()
    await afterRestart.close()
    const reopened = new BrowserExtensionProfileDocumentStore(root)
    expect(reopened.read(PROFILE, EXTENSION)).toEqual({ ...SAVED, lastOpened: 1 })
  }
)
