import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { dispatch } from '../dispatch/dispatch'

const PROJECT = '/srv/repo'

async function ask(command: 'mcp exec' | 'mcp env'): Promise<void> {
  const client = new RuntimeClient('/mock/orca')
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    ok: true,
    id: 'mock-response',
    _meta: { runtimeId: 'mock-host' },
    result: { on: false }
  })
  const failed = await dispatch(command.split(' '), {
    client,
    flags: new Map([
      ['id', 'dbserver1'],
      ['agent', 'cursor'],
      ['workspace', 'workspace-1']
    ]),
    cwd: PROJECT,
    json: false
  }).then(
    () => null,
    (error: unknown) => error
  )
  expect(failed).toMatchObject({ code: 'mcp_server_off' })
  expect(call).toHaveBeenCalledTimes(1)
  expect(call).toHaveBeenCalledWith('mcpServers.connect', {
    id: 'dbserver1',
    agent: 'cursor',
    workspaceId: 'workspace-1',
    cwd: PROJECT
  })
}

it('sends the project folder when exec and env ask the host for a server', async () => {
  await ask('mcp exec')
  await ask('mcp env')
})
