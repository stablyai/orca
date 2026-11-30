import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  ORCAD_MOBILE_WEB_MANIFEST,
  ORCAD_PROVIDER_EXEC_FILENAME,
  ORCAD_SERVER_TARGET_FILENAME,
  orcadArtifactFilenames,
  orcadMobileWebAssetFilenames
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { orcadAgentBrowserNativeName } from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import { computeOrcadFullVersion } from '../../../../config/scripts/orcad-distribution/server-bundle/orcad-artifact-version.mjs'
import { listOrcadArtifactFilenames, readOrcadArtifactIdentity } from './orcad-artifact-identity'
import { verifiedArtifactIdentity } from './orcad-artifact-source-verification'
import { fileSha256 } from '../../node-runtime/pinned-runtime-materializer'

const TARGET = 'linux-x64-glibc'
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function slot(withBrowser: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'orcad-identity-'))
  dirs.push(dir)
  const put = (name: string, bytes: string): void => {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), bytes)
  }
  put(ORCAD_SERVER_TARGET_FILENAME, TARGET)
  const manifest = JSON.stringify({ assets: [{ path: 'index.html' }] })
  put(ORCAD_MOBILE_WEB_MANIFEST, manifest)
  for (const name of orcadArtifactFilenames(TARGET, orcadMobileWebAssetFilenames(manifest))) {
    if (name !== ORCAD_SERVER_TARGET_FILENAME && name !== ORCAD_MOBILE_WEB_MANIFEST) {
      put(name, `bytes of ${name}`)
    }
  }
  if (withBrowser) {
    put(orcadAgentBrowserNativeName('linux', 'x64', 'glibc'), 'browser driver bytes')
  }
  return dir
}

// #45450: one release's server is one build, whether or not the desktop shipped the browser driver.
it('names one build for a slot with and without the optional browser driver', async () => {
  const bare = slot(false)
  const withBrowser = slot(true)
  const built = computeOrcadFullVersion(bare, { target: TARGET })
  expect(computeOrcadFullVersion(withBrowser, { target: TARGET })).toBe(built)
  expect(await readOrcadArtifactIdentity(bare)).toBe(built)
  expect(await readOrcadArtifactIdentity(withBrowser)).toBe(built)
  // The desktop materializes slots from its template: that version must match the server's read.
  expect(await materializedVersion(withBrowser)).toBe(built)
  // The delivered driver is still among the files a replaced install re-qualifies on.
  expect(await listOrcadArtifactFilenames(withBrowser)).toContain(
    orcadAgentBrowserNativeName('linux', 'x64', 'glibc')
  )
})

/** The version the desktop's template materializer gives the slot, the browser source optional. */
async function materializedVersion(dir: string): Promise<string> {
  const browser = orcadAgentBrowserNativeName('linux', 'x64', 'glibc')
  const sources = (await listOrcadArtifactFilenames(dir)).map((filename) => ({
    filename,
    path: join(dir, filename),
    ...(filename === browser ? { optional: true as const } : {})
  }))
  const expected = new Map<string, { sha256: string; label: string }>()
  for (const source of sources) {
    const sha256 = (await fileSha256(source.path)) ?? ''
    expected.set(source.filename, { sha256, label: source.filename })
  }
  return (await verifiedArtifactIdentity(sources, expected, null, Date.now(), false)).fullVersion
}

it('names another build when a required file changes', async () => {
  const dir = slot(false)
  const before = await readOrcadArtifactIdentity(dir)
  writeFileSync(join(dir, ORCAD_PROVIDER_EXEC_FILENAME), 'other bytes')
  expect(await readOrcadArtifactIdentity(dir)).not.toBe(before)
})
