import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'

const session = (token: string) =>
  JSON.stringify({ 'cursor::session': { key: token, user_id: 'user-a', refresh_token: token } })

it('re-stamps the Grok catalog when sign-in or the default model changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-grok-catalog-stamp-'))
  try {
    const grokHome = join(root, 'home', '.grok')
    const executable = join(root, process.platform === 'win32' ? 'grok.cmd' : 'grok')
    await mkdir(grokHome, { recursive: true })
    await writeFile(executable, '', { mode: 0o755 })
    const spec = acpLaunchSpecFor('grok')
    if (!spec) {
      throw new Error('grok has no ACP launch spec')
    }
    const probe = createAcpModelCatalogProbe(spec, {
      dataDirectory: join(root, 'data'),
      homePath: join(root, 'home'),
      resolveEnvironment: async () => ({ PATH: root }),
      resolveCommand: () => executable
    })
    const authPath = join(grokHome, 'auth.json')
    const stamp = async () =>
      (await probe.resolve?.({ variable: 'GROK_HOME', path: grokHome }, '', 'snapshot'))?.inputStamp

    // A stale token still advertises cached sign-in, but grok then lists only Auto.
    await writeFile(authPath, session('stale-token'))
    const stale = await stamp()
    await writeFile(authPath, session('stale-token'))
    expect(await stamp()).toBe(stale)

    await writeFile(authPath, session('fresh-token'))
    const fresh = await stamp()
    expect(fresh).not.toBe(stale)

    // Picking a default model in grok rewrites config.toml, which the listing's default follows.
    await writeFile(join(grokHome, 'config.toml'), '[models]\ndefault = "grok-b"\n')
    expect(await stamp()).not.toBe(fresh)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
