import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { localizeManifestString, readBrowserExtensionManifest } from './browser-extension-manifest'

const root = mkdtempSync(join(tmpdir(), 'orca-extension-manifest-'))

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeLocale(
  dir: string,
  locale: string,
  messages: Record<string, { message: string; placeholders?: Record<string, { content: string }> }>
): void {
  const localeDir = join(dir, '_locales', locale)
  mkdirSync(localeDir, { recursive: true })
  writeFileSync(join(localeDir, 'messages.json'), JSON.stringify(messages))
}

describe('localizeManifestString', () => {
  it('replaces inline, multiple, and hyphenated __MSG_ tokens and unescapes $$', async () => {
    const dir = join(root, 'localized')
    writeLocale(dir, 'en', {
      'app-name': { message: 'Orca Reader' },
      edition: { message: 'Pro' },
      price: {
        message: 'Save $$5 with $brand-name$ ($$brand-name$)',
        placeholders: { 'brand-name': { content: 'Orca' } }
      }
    })
    writeFileSync(
      join(dir, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: '__MSG_app-name__ (__MSG_edition__) - Beta',
        version: '1.0.0',
        default_locale: 'en'
      })
    )

    const summary = await readBrowserExtensionManifest(dir)
    expect(summary.name).toBe('Orca Reader (Pro) - Beta')
    expect(
      await localizeManifestString(
        dir,
        { default_locale: 'en' },
        '__MSG_app-name__-__MSG_edition__'
      )
    ).toBe('Orca Reader-Pro')
    expect(await localizeManifestString(dir, { default_locale: 'en' }, '__MSG_price__')).toBe(
      'Save $5 with Orca ($brand-name$)'
    )
    expect(
      await localizeManifestString(dir, { default_locale: 'en' }, 'Keep __MSG_missing-key__')
    ).toBe('Keep __MSG_missing-key__')
  })
})
