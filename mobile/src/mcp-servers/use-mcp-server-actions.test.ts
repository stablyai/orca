import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { PhoneMcpServer } from './mcp-server-operations'
import { useMcpServerActions } from './use-mcp-server-actions'

const host = vi.hoisted(() => ({ exists: true, reply: Promise.withResolvers<void>() }))

vi.mock('../platform/haptics/haptics', () => ({ triggerError: () => {} }))
vi.mock('./mcp-server-stale-toast', () => ({ showMcpAppliesToast: async () => {} }))
vi.mock('./mcp-server-operations', () => {
  const operation = (request: () => Promise<unknown>) => ({
    request,
    interpret: (reply: unknown) => reply
  })
  return {
    mcpServerSetSharedProcess: operation(async () => {
      if (!host.exists) {
        throw new Error('mcp_server_gone')
      }
      await host.reply.promise
      return { server: { id: 's1' } }
    }),
    mcpServerRemove: operation(async () => {
      host.exists = false
      return {}
    })
  }
})

it('keeps a removed server removed while switch writes are still out', async () => {
  const held = new Set(['s1'])
  const failures: string[] = []
  let actions!: ReturnType<typeof useMcpServerActions>
  function Probe() {
    actions = useMcpServerActions({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked operations ignore the client
      client: {} as NonNullable<Parameters<typeof useMcpServerActions>[0]['client']>,
      list: null,
      applyServer: (server, removedId) =>
        server ? held.add(server.id) : held.delete(removedId ?? ''),
      applyAgentFiles: () => {},
      showToast: () => {},
      showFailure: (message) => failures.push(message),
      t: (_key: string, fallback: string) => fallback
    })
    return null
  }
  act(() => void create(createElement(Probe)))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these writes read only the id
  const server = { id: 's1', name: 'docs' } as PhoneMcpServer

  // A double tap: the second write is sent only after the first is answered.
  await act(async () => actions.setShared(server, true))
  act(() => actions.setShared(server, false))
  act(() => actions.remove(server, () => {}))
  await act(async () => actions.confirm?.onConfirm())
  await act(async () => host.reply.resolve())

  expect([...held]).toEqual([])
  expect(failures).toEqual([])
})
