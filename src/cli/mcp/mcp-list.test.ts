import { expect, it, vi } from 'vitest'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

it('includes only host inventory metadata in JSON', async () => {
  const client = new RuntimeClient('/mock/orca')
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    ok: true,
    id: 'mock-response',
    _meta: { runtimeId: 'mock-host' },
    result: {
      servers: [
        {
          id: 'srv-id-01',
          name: 'documents',
          transport: 'http',
          detail: 'https://private.example/?secret=hidden',
          remote: true,
          signIn: { detail: 'private sign-in metadata' },
          agentsOff: ['codex'],
          plugin: { key: 'acme.docs', name: 'Documents' },
          workspaces: { later: true, on: [], off: ['private-workspace'] }
        }
      ]
    }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await dispatch(['mcp', 'list'], { client, flags: new Map(), cwd: '.', json: true })
    expect(call).toHaveBeenCalledWith('mcpServers.list', {})
    expect(JSON.parse(log.mock.calls[0]?.[0]).result).toEqual({
      servers: [
        {
          id: 'srv-id-01',
          name: 'documents',
          transport: 'http',
          agentsOff: ['codex'],
          enabledForNewWorkspaces: true,
          enabledWorkspaceCount: 0,
          disabledWorkspaceCount: 1,
          pluginKey: 'acme.docs'
        }
      ]
    })
  } finally {
    log.mockRestore()
  }
})
