import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const userData = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => userData.path } }))
userData.path = mkdtempSync(join(tmpdir(), 'orca-extension-json-'))

const { browserExtensionIdForUnpackedFolder, prepareBrowserExtensionDirectory } =
  await import('./browser-extension-load-directory')
const { readBrowserExtensionManifest } = await import('./browser-extension-manifest')

function writeExtension(name: string, manifest: string, messages = '{}'): string {
  const directory = join(userData.path, name)
  mkdirSync(join(directory, '_locales', 'en'), { recursive: true })
  writeFileSync(join(directory, 'manifest.json'), manifest)
  writeFileSync(join(directory, '_locales', 'en', 'messages.json'), messages)
  return directory
}

describe('comments in extension JSON', () => {
  it('loads an unpacked folder whose manifest and messages have comments, as Chrome does', async () => {
    const directory = writeExtension(
      'commented',
      `{
  // Loads unpacked for development.
  "manifest_version": 3,
  "name": "__MSG_name__", /* localized */
  "version": "1.0",
  "default_locale": "en",
  "description": "a // b /* c */ d",
  "homepage_url": "https://example.com/a" // site
}`,
      '{\n  // Shown in the list.\n  "name": { "message": "Demo" }\n}'
    )
    await expect(readBrowserExtensionManifest(directory)).resolves.toMatchObject({
      name: 'Demo',
      version: '1.0'
    })
    const id = await browserExtensionIdForUnpackedFolder(directory)
    const prepared = await prepareBrowserExtensionDirectory({ source: 'unpacked', path: directory })
    expect(prepared.extensionId).toBe(id)
    await expect(readBrowserExtensionManifest(prepared.directory)).resolves.toMatchObject({
      name: 'Demo'
    })
  })

  it('still refuses a trailing comma, as Chrome does, and names its line', async () => {
    const directory = writeExtension(
      'trailing-comma',
      '{\n  // Demo\n  "manifest_version": 3,\n  "name": "Demo",\n  "version": "1.0",\n}'
    )
    await expect(readBrowserExtensionManifest(directory)).rejects.toThrow(/line 6 column 1/)
  })
})
