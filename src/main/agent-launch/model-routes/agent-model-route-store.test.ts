import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentModelRouteLiveKey } from '../../../shared/agent-launch/model-routes/agent-model-routes'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { RuntimeClientSettingsController } from '../../runtime/client/settings/runtime-client-settings'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  agentModelRouteLiveSync,
  agentModelRouteSettings,
  bindAgentModelRouteStore
} from './agent-model-route-store'

async function startModelServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a bound TCP address')
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
}

type FakeSettings = ReturnType<RuntimeStore['getSettings']>

function createFakeStore(initial: Partial<FakeSettings> = {}) {
  let settings: FakeSettings = {
    workspaceDir: '',
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: '',
    branchPrefixCustom: '',
    ...initial
  }
  const listeners = new Set<(updates: Partial<GlobalSettings>) => void>()
  return {
    getSettings: () => settings,
    updateSettings: (updates: Partial<GlobalSettings>, options?: { notifyListeners?: boolean }) => {
      settings = { ...settings, ...updates }
      if (options?.notifyListeners) {
        for (const listener of listeners) {
          listener(updates)
        }
      }
      return settings
    },
    onSettingsChanged: (listener: (updates: Partial<GlobalSettings>) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

describe('agentModelRouteStore headless lifecycle', () => {
  const cleanups: (() => void | Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.()
    }
  })

  it('syncs /v1/models with apiKeyFile on startup and unbinds cleanly on shutdown', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'orca-route-store-'))
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }))
    const apiKeyFile = join(tempDir, 'omlx-api-key')
    writeFileSync(apiKeyFile, 'secret-omlx-token\n')

    const seenAuth: string[] = []
    const server = await startModelServer((req, res) => {
      seenAuth.push(req.headers.authorization ?? '')
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'Qwen3.8-Flash-Next-Q8_0', object: 'model' }] }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => server.close())

    const store = createFakeStore({
      agentModelRouteSources: [
        {
          id: 'omlx-splash',
          label: 'oMLX + Splash',
          baseUrl: server.baseUrl,
          apiKeyFile,
          agents: ['claude', 'codex'],
          command: '/data/home/.orca-local-models/bin/omlx-agent {agent} --route-model={model}'
        }
      ]
    })

    const unbind = bindAgentModelRouteStore(store)
    cleanups.push(unbind)

    const live = await agentModelRouteLiveSync()?.liveModels()
    expect(live).toEqual(
      new Set([agentModelRouteLiveKey('omlx-splash', 'Qwen3.8-Flash-Next-Q8_0')])
    )
    expect(seenAuth).toContain('Bearer secret-omlx-token')
    expect(agentModelRouteSettings()?.agentModelRoutes?.claude?.map((r) => r.model)).toEqual([
      'Qwen3.8-Flash-Next-Q8_0'
    ])
    expect(store.getSettings().agentModelRoutes?.codex?.[0]?.command).toBe(
      '/data/home/.orca-local-models/bin/omlx-agent codex --route-model=Qwen3.8-Flash-Next-Q8_0'
    )

    unbind()
    expect(agentModelRouteLiveSync()).toBeNull()
    expect(agentModelRouteSettings()).toBeUndefined()
  })

  it('re-syncs immediately on live settings.update without restart and exposes routes in client settings', async () => {
    let modelRequests = 0
    const server = await startModelServer((req, res) => {
      if (req.url === '/v1/models') {
        modelRequests += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'Qwen3.8-Flash-Next-Q8_0', object: 'model' }] }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => server.close())

    const store = createFakeStore({})
    const unbind = bindAgentModelRouteStore(store)
    cleanups.push(unbind)

    // Initial startup sync completes with no sources (warming the TTL cache).
    expect(await agentModelRouteLiveSync()?.liveModels()).toEqual(new Set())
    expect(store.getSettings().agentModelRoutes ?? {}).toEqual({})

    const controller = new RuntimeClientSettingsController(store, undefined, undefined, () => true)
    const reply = await controller.update({
      agentModelRouteSources: [
        {
          id: 'omlx-splash',
          label: 'oMLX + Splash',
          baseUrl: server.baseUrl,
          agents: ['claude', 'codex'],
          command: '/data/home/.orca-local-models/bin/omlx-agent {agent} --route-model={model}'
        }
      ]
    })

    expect(modelRequests).toBe(1)
    expect(reply.agentModelRoutes?.claude?.map((r) => r.model)).toEqual(['Qwen3.8-Flash-Next-Q8_0'])
    expect(reply.agentModelRoutes?.codex?.map((r) => r.model)).toEqual(['Qwen3.8-Flash-Next-Q8_0'])
    expect(controller.get().agentModelRoutes?.claude?.map((r) => r.model)).toEqual([
      'Qwen3.8-Flash-Next-Q8_0'
    ])
    expect(agentModelRouteLiveSync()?.lastLiveModels()).toEqual(
      new Set([agentModelRouteLiveKey('omlx-splash', 'Qwen3.8-Flash-Next-Q8_0')])
    )
  })
})
