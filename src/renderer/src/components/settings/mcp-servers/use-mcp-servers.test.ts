// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { emitMcpServersChangedWindowEvent } from '@/lib/mcp-servers-changed-window-event'
import type { McpServerList } from '@/runtime/mcp-servers/mcp-servers-client'

const contactListenersByEnv = new Map<string, Set<() => void>>()
const readMcpServerListMock = vi.fn<(target: RuntimeClientTarget) => Promise<McpServerList>>()

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string, listener: () => void) => {
    let set = contactListenersByEnv.get(environmentId)
    if (!set) {
      set = new Set()
      contactListenersByEnv.set(environmentId, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
    }
  }
}))

vi.mock('@/runtime/mcp-servers/mcp-servers-client', () => ({
  readMcpServerList: (target: RuntimeClientTarget) => readMcpServerListMock(target),
  discoverMcpServers: vi.fn(async () => []),
  readMcpServerProblems: vi.fn(async () => ({})),
  cancelMcpServerProblems: vi.fn()
}))

import { useMcpServers } from './use-mcp-servers'

function makeList(names: string[]): McpServerList {
  return {
    servers: names.map((name) => ({
      id: `id-${name}`,
      name,
      detail: `https://${name}.example.com/mcp`,
      transport: 'http',
      remote: false,
      agentsOff: [],
      workspaces: { later: true, on: [], off: [] },
      sharedProcess: false
    })),
    agentFiles: { grok: false, cursor: false, droid: false, antigravity: false }
  }
}

afterEach(() => {
  contactListenersByEnv.clear()
  readMcpServerListMock.mockReset()
})

describe('useMcpServers', () => {
  it('reloads mounted paired-host servers on mcpServersChanged and on host contact regained', async () => {
    readMcpServerListMock
      .mockResolvedValueOnce(makeList(['linear']))
      .mockResolvedValueOnce(makeList(['linear', 'sentry']))
      .mockResolvedValueOnce(makeList(['linear', 'sentry', 'notion']))

    const target: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
    const { result } = renderHook(() => useMcpServers(target))

    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.list?.servers.map((server) => server.name)).toEqual(['linear'])

    await act(async () => {
      for (const listener of contactListenersByEnv.get('env-1') ?? []) {
        listener()
      }
      await Promise.resolve()
    })
    expect(result.current.list?.servers.map((server) => server.name)).toEqual(['linear', 'sentry'])

    await act(async () => {
      emitMcpServersChangedWindowEvent(toRuntimeExecutionHostId('env-1'))
      await Promise.resolve()
    })
    expect(result.current.list?.servers.map((server) => server.name)).toEqual([
      'linear',
      'sentry',
      'notion'
    ])
    expect(readMcpServerListMock).toHaveBeenCalledTimes(3)
  })
})
