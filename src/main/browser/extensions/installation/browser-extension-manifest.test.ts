import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localizeManifestString } from './browser-extension-manifest'

describe('localizeManifestString', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-extension-manifest-'))
    await mkdir(join(directory, '_locales', 'en'), { recursive: true })
    await writeFile(
      join(directory, '_locales', 'en', 'messages.json'),
      JSON.stringify({
        appName: {
          message: '$Brand$ Helper for $site$',
          placeholders: {
            brand: { content: 'Acme' },
            site: { content: 'GitHub' }
          }
        }
      })
    )
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('fills a message placeholder the way Chrome does', async () => {
    await expect(
      localizeManifestString(directory, { default_locale: 'en' }, '__MSG_appName__')
    ).resolves.toBe('Acme Helper for GitHub')
  })
})
