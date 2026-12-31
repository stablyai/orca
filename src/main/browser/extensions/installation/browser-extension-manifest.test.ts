import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readBrowserExtensionManifest } from './browser-extension-manifest'

it('matches Chromium when adjacent tokens contain placeholders and case variants', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-extension-manifest-'))
  try {
    const locale = join(root, '_locales', 'en')
    await mkdir(locale, { recursive: true })
    await writeFile(
      join(root, 'manifest.json'),
      JSON.stringify({ name: '__MSG_BRAND____MSG_price__!', version: '1', default_locale: 'en' })
    )
    await writeFile(
      join(locale, 'messages.json'),
      JSON.stringify({
        brand: {
          message: '$label$',
          placeholders: { label: { content: '__MSG_price__' }, LABEL: { content: 'other' } }
        },
        BRAND: { message: 'other' },
        price: { message: '$$5' }
      })
    )
    expect((await readBrowserExtensionManifest(root)).name).toBe('__MSG_price__$$5!')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
