import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { pluginFrameKey, pluginFrameUrl } from '../../../shared/plugins/frames/plugin-frame-guest'
import { PluginMarketplaceInstaller } from '../catalog/plugin-marketplace-installer'
import { PluginMarketplaceService } from '../catalog/plugin-marketplace-service'
import { installPluginFromCli } from '../cli/plugin-cli-install'
import { updatePluginFromCli } from '../cli/plugin-cli-update'
import { createPluginFrameRequestHandler } from '../panels/plugin-frame-protocol'
import { PluginService } from '../plugin-service'
import { installPluginFromLocalPath } from './plugin-install'

const hostVersion = '1.4.0'
const pluginKey = 'samples.demo'
const frameKey = pluginFrameKey(pluginKey)
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it.each(['install', 'update'] as const)(
  'restores an approved panel when %s brings the same bytes to a damaged folder',
  async (action) => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-plugin-damaged-'))
    const sourcePath = await realpath(await mkdtemp(join(tmpdir(), 'orca-plugin-source-')))
    roots.push(userDataPath, sourcePath)
    await mkdir(join(sourcePath, 'src'))
    await writeFile(join(sourcePath, 'src', 'panel.tsx'), 'export default () => null\n')
    await writeFile(
      join(sourcePath, 'orca-plugin.json'),
      JSON.stringify({
        manifestVersion: 1,
        id: 'demo',
        publisher: 'samples',
        name: 'Demo',
        version: '1.0.0',
        engines: { orca: '>=1.0.0' },
        pluginApi: 1,
        contributes: {
          panels: [{ id: 'panel', title: 'Panel', ui: 'components', entry: 'src/panel.tsx' }]
        },
        capabilities: []
      })
    )
    const pluginsDir = join(userDataPath, 'plugins')
    const installed = await installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion })
    if (!installed.ok) {
      throw new Error(installed.error)
    }
    const service = new PluginService({
      userDataPath,
      hostVersion,
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => ({ [pluginKey]: installed.consentFingerprint }),
      getDevPluginPaths: () => []
    })
    const marketplace = new PluginMarketplaceService({ pluginsDataDir: userDataPath })
    const deps = {
      service,
      catalogs: {
        marketplace,
        installer: new PluginMarketplaceInstaller({
          userDataPath,
          hostVersion,
          marketplace,
          revokeConsent: () => async () => {}
        })
      },
      applyConsent: async () => {},
      executionHost: 'local',
      caller: undefined
    }
    const panelStatus = async (): Promise<number> => {
      const serve = createPluginFrameRequestHandler(
        {
          findApprovedPluginByFrameKey: () => service.findApprovedPlugin(pluginKey),
          compileSourceModule: async ({ bytes }) => bytes.toString()
        },
        frameKey
      )
      return (await serve(new Request(pluginFrameUrl(frameKey, 'src/panel.tsx')))).status
    }
    try {
      await service.initialize()
      expect(await panelStatus()).toBe(200)

      await writeFile(join(pluginsDir, pluginKey, installed.contentHash, '.DS_Store'), 'stray')
      expect(await panelStatus()).toBe(404)

      const outcome =
        action === 'install'
          ? await installPluginFromCli(deps, { kind: 'local-path', path: sourcePath }, undefined)
          : await updatePluginFromCli(deps, pluginKey, undefined)
      expect(outcome).toMatchObject({ contentHash: installed.contentHash, approval: 'kept' })
      expect(await panelStatus()).toBe(200)
      expect(
        (await readdir(join(pluginsDir, pluginKey))).filter((name) =>
          name.startsWith(installed.contentHash)
        )
      ).toEqual([installed.contentHash])

      if (action === 'update') {
        expect(await updatePluginFromCli(deps, pluginKey, undefined)).toMatchObject({
          status: 'up-to-date'
        })
      }
    } finally {
      await service.dispose()
    }
  }
)
