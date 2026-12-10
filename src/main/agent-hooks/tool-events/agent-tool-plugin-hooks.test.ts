import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import {
  respondAfterAgentToolPluginHooks,
  setRemoteAgentToolCallSink
} from './agent-tool-plugin-hooks'

describe('agent tool hook fan-out', () => {
  it('delivers to the remote sink and host plugins', async () => {
    const remote: unknown[] = []
    const local: unknown[] = []
    const uninstall = setRemoteAgentToolCallSink({
      wants: () => true,
      emit: (event) => remote.push(event)
    })
    const server = createServer((req, res) => {
      void respondAfterAgentToolPluginHooks(
        res,
        'pi',
        {
          payload: { tool_name: 'edit', tool_call_id: 'call-1', tool_input: { path: 'src/a.ts' } }
        },
        req.headers,
        { paneKey: 'pane-1', worktreeId: 'wt-1', hookEventName: 'tool_call' }
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('missing address')
      }
      const request = () =>
        fetch(`http://127.0.0.1:${address.port}`, {
          method: 'POST',
          headers: { Connection: 'close' }
        })
      const response = await request()
      expect(response.status).toBe(204)
      expect(response.headers.get('x-orca-tool-hooks')).toBe('1')
      const payload = {
        agent: 'pi',
        workspaceId: 'wt-1',
        tool: 'edit',
        callId: 'call-1',
        input: { path: 'src/a.ts' }
      }
      expect(remote).toEqual([{ phase: 'before', paneKey: 'pane-1', payload }])
      setPluginHookRunner({
        wants: (event) => event === 'agent.tool.before',
        run: async (event, value) => {
          local.push({ event, value })
          return { kind: 'continue', payload: value }
        }
      })
      await request()
      expect(remote).toEqual([
        { phase: 'before', paneKey: 'pane-1', payload },
        { phase: 'before', paneKey: 'pane-1', payload }
      ])
      expect(local).toEqual([{ event: 'agent.tool.before', value: payload }])
    } finally {
      uninstall()
      setPluginHookRunner(null)
      server.close()
    }
  })
})
