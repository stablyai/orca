import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { expect, it } from 'vitest'
import {
  getOpenCodePluginSource,
  getOpenCode2PluginSource
} from '../../opencode/status-hooks/plugin-source/status-plugin-module-source'
import { getPiAgentStatusExtensionSource } from '../../pi/managed-extensions/agent-status/agent-status-extension-source'
import { applyHookSettings } from '../installation/agent-hook-host-settings'
import { AgentHookServer } from './agent-hook-server'
import { PANE } from './testing/server.test-fixtures'

type Plugin = {
  OrcaOpenCodeStatusPlugin: () => Promise<{ event: (input: unknown) => Promise<void> }>
  default: (api: {
    on: (name: string, handler: (event: unknown, context: unknown) => void) => void
  }) => void
}

it.each(['opencode', 'opencode2', 'pi', 'omp'] as const)(
  'acknowledges and discards disabled %s events without a retry',
  async (agent) => {
    const server = new AgentHookServer()
    server['openCodeSessionBinding'].setDepsForTests({
      dbPath: () => ':memory:',
      listSessions: async () => [],
      listPanes: () => [],
      sweep: async () => []
    })
    const on = { agentHookAdmission: { version: 3 as const, phase: 'settled' as const } }
    try {
      await server.start()
      const coords = server.buildPtyEnv()
      const env = {
        ...coords,
        ORCA_PANE_KEY: PANE,
        ORCA_TAB_ID: 'tab-1',
        ORCA_WORKTREE_ID: 'wt-1'
      }
      const source =
        agent === 'opencode'
          ? getOpenCodePluginSource()
          : agent === 'opencode2'
            ? getOpenCode2PluginSource()
            : getPiAgentStatusExtensionSource(agent)
      const { code } = transformSync(source, {
        format: 'cjs',
        loader: 'ts',
        define: { 'import.meta.url': '"file:///plugins/status.js"' }
      })
      let reply = Promise.withResolvers<Response>()
      const plugin: Plugin = runInNewContext(`${code}\nmodule.exports`, {
        module: {},
        process: { env, argv: ['node', agent], pid: 100 },
        console,
        Buffer,
        URL,
        AbortController,
        setTimeout,
        clearTimeout,
        fetch: (...args: Parameters<typeof fetch>) => {
          const response = fetch(...args)
          reply.resolve(response)
          return response
        }
      })
      let send: (id: string) => Promise<void> | void
      if (agent === 'pi' || agent === 'omp') {
        const handlers = new Map<string, (event: unknown, context: unknown) => void>()
        plugin.default({ on: (name, fn) => handlers.set(name, fn) })
        send = (id) => handlers.get('before_agent_start')!({ prompt: id }, {})
      } else {
        const hooks = await plugin.OrcaOpenCodeStatusPlugin()
        send = (id) =>
          hooks.event({ event: { type: 'session.created', properties: { info: { id } } } })
      }
      for (const settings of [
        { ...on, agentStatusHooksEnabled: false },
        { agentHookAdmission: { ...on.agentHookAdmission, selectedHookIds: ['claude' as const] } },
        on
      ]) {
        applyHookSettings(server, settings)
        reply = Promise.withResolvers<Response>()
        expect(server.getStatusSnapshotForPane(PANE)).toEqual([])
        await send(settings === on ? 'fresh' : 'disabled')
        expect((await reply.promise).status).toBe(204)
        expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(settings === on ? 1 : 0)
      }
      applyHookSettings(server, { agentStatusHooksEnabled: false })
      const legacy = await fetch(`http://127.0.0.1:${coords.ORCA_AGENT_HOOK_PORT}/hook/${agent}`, {
        method: 'POST',
        headers: { 'X-Orca-Agent-Hook-Token': coords.ORCA_AGENT_HOOK_TOKEN },
        body: '{}'
      })
      expect(legacy.status).toBe(404)
    } finally {
      server.stop()
    }
  }
)
