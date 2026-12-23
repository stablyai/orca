import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { PluginViewDesktop } from '../../../plugins/view/plugin-view-desktop'
import { OrcaRuntimeService } from '../../orca-runtime'
import { PLUGIN_VIEW_METHODS, setPluginViewForRpc } from '../methods/plugins/plugin-view'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { openFramedSession, waitFor } from './runtime-rpc-test-harness'

// A shot its local CLI gave up on must learn it, or it still runs when its turn in the window comes.
it('aborts each plugin shot whose local caller disconnects while it waits', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'local-disconnect-plugin-shot-'))
  const waiting: string[] = []
  const aborted: string[] = []
  const waitTurn = (method: string) => (_params: unknown, signal?: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      waiting.push(method)
      signal?.addEventListener('abort', () => {
        aborted.push(method)
        reject(signal.reason)
      })
    })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these RPCs reach only the four shot methods.
  setPluginViewForRpc({
    shot: waitTurn('plugins.shot'),
    shotEditor: waitTurn('plugins.shotEditor'),
    shotChrome: waitTurn('plugins.shotChrome'),
    shotReplay: waitTurn('plugins.shotReplay')
  } as unknown as PluginViewDesktop)
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    methods: PLUGIN_VIEW_METHODS
  })
  await server.start()
  try {
    const metadata = readRuntimeMetadata(userDataPath)!
    // Qualified `<publisher>.<id>` keys: the params check refuses any other before its handler.
    const sessions = [
      { method: 'plugins.shot', params: { pluginKey: 'acme.board' } },
      {
        method: 'plugins.shotEditor',
        params: { pluginKey: 'acme.board', filePath: '/work/plan.board' }
      },
      { method: 'plugins.shotChrome', params: { pluginKey: 'acme.board', region: 'status-bar' } },
      {
        method: 'plugins.shotReplay',
        params: { pluginKey: 'acme.board', panelId: 'main', scenario: 's', tree: null }
      }
    ].map(({ method, params }) =>
      openFramedSession(metadata.transports[0]!.endpoint, {
        id: method,
        method,
        params,
        authToken: metadata.authToken
      })
    )
    await waitFor(() => waiting.length === 4)
    for (const session of sessions) {
      session.socket.destroy()
    }
    await waitFor(() => aborted.length === 4)
    expect(aborted.sort()).toEqual([
      'plugins.shot',
      'plugins.shotChrome',
      'plugins.shotEditor',
      'plugins.shotReplay'
    ])
  } finally {
    setPluginViewForRpc(null)
    await server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
