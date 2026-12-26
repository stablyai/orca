import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runElectronFixture } from '../electron-fixtures/electron-fixture-run'
import { buildPopupIdentityProbe } from '../electron-fixtures/popup-identity-electron-probe'

const root = mkdtempSync(join(tmpdir(), 'orca-doc-preview-network-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Stands in for the owning server's read, which would need a paired runtime. */
const LOCAL_READER_ID = 'virtual:local-doc-preview-file-reader'
const LOCAL_READER = `
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
export const readDocPreviewFile = async (grant, relativePath) => ({
  ok: true,
  bytes: await readFile(join(grant.root, relativePath)),
  contentType: (relativePath.endsWith('.js') ? 'text/javascript' : 'text/html') + '; charset=utf-8'
})`

describe('document preview outside-request notice under Electron', () => {
  // Boots a real Electron: the policy, violation events and world isolation are Chromium's.
  it('counts what the policy refused per document, and nothing a page forges or hides', async () => {
    const home = join(root, 'home')
    mkdirSync(home)
    await buildPopupIdentityProbe(
      root,
      join(process.cwd(), 'src/preload/doc-preview-link.ts'),
      'doc-preview-preload.cjs'
    )
    const result = await runElectronFixture(
      join(import.meta.dirname, 'testing/doc-preview-network-block-electron-fixture.ts'),
      { ORCA_DOC_PREVIEW_PRELOAD: join(root, 'doc-preview-preload.cjs'), HOME: home },
      {
        isolatedEnvironment: true,
        plugins: [
          {
            name: 'local-doc-preview-reads',
            enforce: 'pre',
            resolveId: (id) => (id.endsWith('/doc-preview-file-reader') ? LOCAL_READER_ID : null),
            load: (id) => (id === LOCAL_READER_ID ? LOCAL_READER : null)
          },
          {
            name: 'external-native-addons',
            enforce: 'pre',
            resolveId: (id) => (id.endsWith('.node') ? { id, external: true } : null)
          }
        ]
      }
    )

    const notice = {
      grantId: expect.stringMatching(/^[0-9a-f]{32}$/),
      reason: 'network-blocked',
      count: 5,
      hostCount: 4,
      hosts: expect.toSatisfy(
        (hosts: string[]) =>
          [...hosts].sort().join() ===
          'cdn.example.test,fonts.example.test,frame.example.test,sentinel.example.test'
      )
    }
    expect(result.output, `${result.stdout}\n${result.stderr}`).toMatchObject({
      documentLoaded: true,
      firstLoad: notice,
      reload: notice,
      // document.open() strips page listeners, so this one must be re-armed.
      rewritten: { ...notice, count: 1, hostCount: 1, hosts: ['sentinel.example.test'] }
    })
  }, 60_000)
})
