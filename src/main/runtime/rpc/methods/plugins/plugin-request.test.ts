import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getUserPluginsDir } from '../../../../plugins/discovery/plugin-discovery'
import { installPluginFromLocalPath } from '../../../../plugins/installation/plugin-install'
import { PluginService } from '../../../../plugins/plugin-service'
import type { PluginWorkerHandle } from '../../../../plugins/workers/parent-process/plugin-host-process-types'
import type { PluginWorkerFactory } from '../../../../plugins/workers/worker-supervision/plugin-worker-startup'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { PLUGIN_DEV_REQUEST_METHODS } from './plugin-dev-request'
import { setPluginServiceForRpc } from './plugins'

const roots: string[] = []
const services: PluginService[] = []

afterEach(async () => {
  setPluginServiceForRpc(null)
  await Promise.all(services.splice(0).map((service) => service.dispose()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: plugin handlers never touch the runtime.
const context: RpcContext = { runtime: {} as RpcContext['runtime'], caller: { kind: 'local-cli' } }

function method(name: string) {
  const found = eraseRpcMethods(PLUGIN_DEV_REQUEST_METHODS).find((m) => m.name === name)
  if (!found || 'stream' in found) {
    throw new Error(`${name} is missing`)
  }
  return found
}

async function installedService(approved: boolean) {
  const source = await realpath(await mkdtemp(join(tmpdir(), 'orca-request-source-')))
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), 'orca-request-profile-')))
  roots.push(source, userDataPath)
  const manifest = {
    manifestVersion: 2,
    id: 'notes',
    publisher: 'samples',
    name: 'Notes',
    version: '1.0.0',
    execution: 'trusted-worker',
    main: 'worker.js',
    engines: { orca: '>=1.4.296' },
    capabilities: [{ kind: 'cli:request', handler: 'notes.list' }]
  }
  await writeFile(join(source, 'orca-plugin.json'), JSON.stringify(manifest))
  await writeFile(join(source, 'worker.js'), 'export function activate() {}')
  const installed = await installPluginFromLocalPath({
    pluginsDir: getUserPluginsDir(userDataPath),
    sourcePath: source,
    hostVersion: '1.4.296'
  })
  if (!installed.ok) {
    throw new Error(installed.error)
  }
  const factory = vi.fn<PluginWorkerFactory>(async (): Promise<PluginWorkerHandle> => ({
    commands: [],
    invokeCommand: vi.fn(async () => null),
    requestFromPanel: vi.fn(async ({ name, input, panel }) => ({
      name,
      input,
      caller: panel.contributionId
    })),
    runHook: vi.fn(),
    notifyDataChanged: vi.fn(),
    deliverEvent: vi.fn(),
    lastActivityAt: () => 1_700_000_000_000,
    inFlightCount: () => 0,
    dispose: vi.fn(async () => undefined),
    kill: vi.fn(),
    onExit: vi.fn()
  }))
  const service = new PluginService({
    userDataPath,
    hostVersion: '1.4.296',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: (): Record<string, string> =>
      approved ? { [installed.pluginKey]: installed.consentFingerprint } : {},
    getDevPluginPaths: () => [],
    workerFactory: factory
  })
  services.push(service)
  await service.initialize()
  setPluginServiceForRpc(service, { applyConsent: vi.fn(), applyEnablement: vi.fn() })
  return { pluginKey: installed.pluginKey, factory }
}

it('runs only the exact handler an approved installed plugin grants the CLI', async () => {
  const unapproved = await installedService(false)
  await expect(
    method('plugins.request').handler(
      { pluginKey: unapproved.pluginKey, name: 'notes.list' },
      context
    )
  ).rejects.toThrow(/not installed, enabled and approved/)
  expect(unapproved.factory).not.toHaveBeenCalled()
  await services.pop()?.dispose()

  const { pluginKey, factory } = await installedService(true)
  const request = method('plugins.request')
  await expect(request.handler({ pluginKey, name: 'notes.delete' }, context)).rejects.toThrow(
    /does not expose notes\.delete/
  )
  await expect(
    method('plugins.devRequest').handler({ pluginKey, name: 'notes.list' }, context)
  ).rejects.toThrow()
  const send = (inputJson: string) =>
    request.handler({ pluginKey, name: 'notes.list', inputJson }, context)
  await expect(send(`"é${'x'.repeat(65_533)}"`)).rejects.toThrow(/at most 64 KiB/)
  await expect(send('{')).rejects.toThrow(/not JSON/)
  expect(factory).not.toHaveBeenCalled()
  // Why: 65,534 chars plus quotes is exactly 64 KiB of JSON, the largest --data accepted.
  await expect(send(`"${'x'.repeat(65_534)}"`)).resolves.toMatchObject({ pluginKey })
  // Why: 54,616 bytes as sent, though re-serialized as 1e+21 it would be 65,539.
  await expect(send(`[${Array(10_923).fill('1E21').join(',')}]`)).resolves.toMatchObject({
    pluginKey
  })
  await expect(send('false')).resolves.toEqual({
    pluginKey,
    name: 'notes.list',
    result: { name: 'notes.list', input: false, caller: 'orca-cli' }
  })
})
