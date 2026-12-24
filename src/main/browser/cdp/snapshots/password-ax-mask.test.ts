import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { BrowserError } from '../../browser-error'
import { acquireElectronDebugger } from '../debugger/electron-debugger-lease'
import { CdpWsProxy } from '../transport/cdp-ws-proxy'
import {
  connect,
  createMockWebContents,
  mockAsWebContents,
  sendAndReceive,
  type MockWebContents
} from '../transport/cdp-ws-proxy-test-harness'
import { maskPasswordAxTreeResult } from './password-ax-mask'

vi.mock('electron', () => ({
  webContents: { fromId: vi.fn() }
}))

function buildTextboxSubtree(opts: {
  id: number
  backendDOMNodeId: number
  label: string
  value?: string
}): Record<string, unknown>[] {
  const boxId = String(opts.id)
  const genericId = String(opts.id + 1)
  const staticId = String(opts.id + 2)
  const inlineId = String(opts.id + 3)
  if (!opts.value) {
    return [
      {
        nodeId: boxId,
        backendDOMNodeId: opts.backendDOMNodeId,
        role: { type: 'role', value: 'textbox' },
        name: { type: 'computedString', value: opts.label },
        childIds: [genericId]
      },
      { nodeId: genericId, role: { type: 'role', value: 'generic' }, childIds: [] }
    ]
  }
  return [
    {
      nodeId: boxId,
      backendDOMNodeId: opts.backendDOMNodeId,
      role: { type: 'role', value: 'textbox' },
      name: { type: 'computedString', value: opts.label },
      value: { type: 'string', value: opts.value },
      childIds: [genericId]
    },
    { nodeId: genericId, role: { type: 'role', value: 'generic' }, childIds: [staticId] },
    {
      nodeId: staticId,
      role: { type: 'role', value: 'StaticText' },
      name: {
        type: 'computedString',
        value: opts.value,
        sources: [{ type: 'contents', value: { type: 'computedString', value: opts.value } }]
      },
      childIds: [inlineId]
    },
    {
      nodeId: inlineId,
      role: { type: 'role', value: 'InlineTextBox' },
      name: { type: 'computedString', value: opts.value }
    }
  ]
}

function readNodesFromContainer(container: unknown): Record<string, unknown>[] {
  if (!isRecord(container) || !Array.isArray(container.nodes)) {
    throw new Error('Expected nodes array')
  }
  return container.nodes.filter(isRecord)
}

function readAxField(node: Record<string, unknown> | undefined, field: 'value' | 'name'): unknown {
  if (!node) {
    return undefined
  }
  const prop = node[field]
  return isRecord(prop) ? prop.value : undefined
}

describe('CdpWsProxy password AX tree masking', () => {
  let mock: MockWebContents
  let proxy: CdpWsProxy
  let endpoint: string

  beforeEach(async () => {
    mock = createMockWebContents()
    proxy = new CdpWsProxy(mockAsWebContents(mock), () => () => {})
    endpoint = await proxy.start()
  })

  afterEach(async () => {
    await proxy.stop()
  })

  it('masks filled password inputs and their StaticText descendants to 8 bullets while preserving empty and non-password fields', async () => {
    const nodes = [
      ...buildTextboxSubtree({ id: 10, backendDOMNodeId: 101, label: 'Empty Password' }),
      ...buildTextboxSubtree({
        id: 20,
        backendDOMNodeId: 102,
        label: 'Short Password',
        value: '•'
      }),
      ...buildTextboxSubtree({
        id: 30,
        backendDOMNodeId: 103,
        label: 'Nine Password',
        value: '•••••••••'
      }),
      ...buildTextboxSubtree({
        id: 40,
        backendDOMNodeId: 104,
        label: 'Uppercase Type Password',
        value: '•••••••••••••••••••••••••'
      }),
      ...buildTextboxSubtree({
        id: 50,
        backendDOMNodeId: 105,
        label: 'Notes',
        value: '•••'
      })
    ]
    const describeByBackendId: Record<number, Record<string, unknown>> = {
      102: { node: { localName: 'input', attributes: ['id', 'p1', 'type', 'password'] } },
      103: { node: { localName: 'input', attributes: ['id', 'p9', 'type', 'password'] } },
      104: { node: { localName: 'input', attributes: ['id', 'p25', 'TYPE', 'PASSWORD'] } },
      105: { node: { localName: 'input', attributes: ['id', 'notes', 'type', 'text'] } }
    }

    mock.webContents.debugger.sendCommand.mockImplementation(
      async (method?: string, params?: Record<string, unknown>) => {
        if (method === 'Accessibility.getFullAXTree') {
          return { nodes }
        }
        if (method === 'DOM.describeNode' && typeof params?.backendNodeId === 'number') {
          return describeByBackendId[params.backendNodeId] ?? {}
        }
        return {}
      }
    )

    const client = await connect(endpoint)
    const response = await sendAndReceive(client, {
      id: 1,
      method: 'Accessibility.getFullAXTree'
    })
    client.close()

    const byId = new Map<string, Record<string, unknown>>()
    for (const node of readNodesFromContainer(response.result)) {
      if (typeof node.nodeId === 'string') {
        byId.set(node.nodeId, node)
      }
    }
    expect(byId.get('10')?.value).toBeUndefined()
    expect(readAxField(byId.get('20'), 'value')).toBe('••••••••')
    expect(readAxField(byId.get('22'), 'name')).toBe('••••••••')
    expect(readAxField(byId.get('23'), 'name')).toBe('••••••••')
    expect(readAxField(byId.get('30'), 'value')).toBe('••••••••')
    expect(byId.get('32')?.name).toEqual({
      type: 'computedString',
      value: '••••••••',
      sources: [{ type: 'contents', value: { type: 'computedString', value: '••••••••' } }]
    })
    expect(readAxField(byId.get('40'), 'value')).toBe('••••••••')
    expect(readAxField(byId.get('42'), 'name')).toBe('••••••••')
    // Non-password input with literal bullets stays untouched.
    expect(readAxField(byId.get('50'), 'value')).toBe('•••')
    expect(readAxField(byId.get('52'), 'name')).toBe('•••')
    expect(JSON.stringify(response)).not.toContain('•••••••••')
  })

  it('forwards the OOPIF sessionId to DOM.describeNode and skips describeNode when no bullet values exist', async () => {
    const oopifNodes = buildTextboxSubtree({
      id: 60,
      backendDOMNodeId: 201,
      label: 'Frame Password',
      value: '••••••••••'
    })
    const plainNodes = buildTextboxSubtree({
      id: 70,
      backendDOMNodeId: 202,
      label: 'Username',
      value: 'alice'
    })

    const describeCalls: { params: unknown; sessionId: string | undefined }[] = []
    mock.webContents.debugger.sendCommand.mockImplementation(
      async (method?: string, params?: Record<string, unknown>, sessionId?: string) => {
        if (method === 'Accessibility.getFullAXTree') {
          return { nodes: sessionId === 'oopif-session-1' ? oopifNodes : plainNodes }
        }
        if (method === 'DOM.describeNode') {
          describeCalls.push({ params, sessionId })
          return { node: { localName: 'input', attributes: ['type', 'password'] } }
        }
        return {}
      }
    )

    const client = await connect(endpoint)
    await sendAndReceive(client, { id: 1, method: 'Accessibility.getFullAXTree' })
    expect(describeCalls).toHaveLength(0)

    const oopifResponse = await sendAndReceive(client, {
      id: 2,
      method: 'Accessibility.getFullAXTree',
      sessionId: 'oopif-session-1'
    })
    client.close()

    const maskedNodes = readNodesFromContainer(oopifResponse.result)
    expect(describeCalls).toEqual([
      { params: { backendNodeId: 201 }, sessionId: 'oopif-session-1' }
    ])
    expect(readAxField(maskedNodes[0], 'value')).toBe('••••••••')
    expect(readAxField(maskedNodes[2], 'name')).toBe('••••••••')
  })

  it('fails closed on detached DOM.describeNode errors and rethrows BrowserError', async () => {
    const nodes = buildTextboxSubtree({
      id: 80,
      backendDOMNodeId: 301,
      label: 'Password',
      value: '••••••••••••'
    })

    const detached = readNodesFromContainer(
      await maskPasswordAxTreeResult({ nodes }, async () => {
        throw new Error('Could not find node with given id')
      })
    )
    expect(readAxField(detached[0], 'value')).toBe('••••••••')
    expect(readAxField(detached[2], 'name')).toBe('••••••••')

    await expect(
      maskPasswordAxTreeResult({ nodes }, async () => {
        throw new BrowserError('browser_access_revoked', 'Remote CLI browser access was revoked')
      })
    ).rejects.toThrow('Remote CLI browser access was revoked')
  })

  it('skips masking work immediately when cancelled before scanning nodes', async () => {
    const describeNode = vi.fn()
    let readCount = 0
    const nodes = buildTextboxSubtree({
      id: 90,
      backendDOMNodeId: 401,
      label: 'Password',
      value: '••••••••••••'
    })
    const guarded = {
      get nodes() {
        readCount += 1
        return nodes
      }
    }
    const result = await maskPasswordAxTreeResult(guarded, describeNode, {
      isCancelled: () => true
    })
    expect(result).toBe(guarded)
    expect(readCount).toBe(0)
    expect(describeNode).not.toHaveBeenCalled()
  })

  it('keeps subsequent clients making progress after client replacement while earlier describe probes are in flight', async () => {
    const manyNodes = Array.from({ length: 12 }, (_, idx) =>
      buildTextboxSubtree({
        id: (idx + 1) * 10,
        backendDOMNodeId: 500 + idx,
        label: `Password ${idx}`,
        value: '••••••••••••'
      })
    ).flat()
    const stalledResolvers: ((value: Record<string, unknown>) => void)[] = []
    let stallFirstBatch = true

    mock.webContents.debugger.sendCommand.mockImplementation(
      async (method?: string, params?: Record<string, unknown>) => {
        if (method === 'Accessibility.getFullAXTree') {
          return { nodes: manyNodes }
        }
        if (method === 'DOM.describeNode' && typeof params?.backendNodeId === 'number') {
          if (stallFirstBatch && stalledResolvers.length < 8) {
            return await new Promise<Record<string, unknown>>((resolve) => {
              stalledResolvers.push(resolve)
            })
          }
          return { node: { localName: 'input', attributes: ['type', 'password'] } }
        }
        return {}
      }
    )

    // Client A saturates all 8 active describe slots and queues waiters.
    const clientA = await connect(endpoint)
    clientA.send(JSON.stringify({ id: 1, method: 'Accessibility.getFullAXTree' }))
    await vi.waitFor(() => expect(stalledResolvers).toHaveLength(8))

    // Client B replaces A and queues behind A, then Client C replaces B.
    const clientB = await connect(endpoint)
    clientB.send(JSON.stringify({ id: 2, method: 'Accessibility.getFullAXTree' }))
    const clientC = await connect(endpoint)
    const clientCReply = sendAndReceive(clientC, { id: 3, method: 'Accessibility.getFullAXTree' })

    // Releasing A's 8 stalled probes must wake C cleanly without detaching the debugger.
    stallFirstBatch = false
    for (const resolve of stalledResolvers) {
      resolve({ node: { localName: 'input', attributes: ['type', 'password'] } })
    }

    const responseC = await clientCReply
    clientA.close()
    clientB.close()
    clientC.close()

    const nodesC = readNodesFromContainer(responseC.result)
    expect(readAxField(nodesC[0], 'value')).toBe('••••••••')
    expect(JSON.stringify(responseC)).not.toContain('••••••••••••')
  })

  it('keeps native DOM.describeNode sends capped at 8 across timeouts, repeated snapshots, and client replacement', async () => {
    const manyNodes = Array.from({ length: 20 }, (_, idx) =>
      buildTextboxSubtree({
        id: (idx + 1) * 10,
        backendDOMNodeId: 600 + idx,
        label: `Password ${idx}`,
        value: '••••••••••••'
      })
    ).flat()
    let nativeDescribeCount = 0

    mock.webContents.debugger.sendCommand.mockImplementation(async (method?: string) => {
      if (method === 'Accessibility.getFullAXTree') {
        return { nodes: manyNodes }
      }
      if (method === 'DOM.describeNode') {
        nativeDescribeCount += 1
        // Never settles to simulate a wedged renderer retaining Electron's pending_requests_.
        return await new Promise<Record<string, unknown>>(() => {})
      }
      return {}
    })

    const client1 = await connect(endpoint)
    const reply1 = await sendAndReceive(client1, { id: 1, method: 'Accessibility.getFullAXTree' })
    expect(nativeDescribeCount).toBe(8)
    expect(JSON.stringify(reply1)).not.toContain('••••••••••••')

    // Second snapshot, replacement client, AND proxy recreation while another lease keeps the
    // debugger attached must all fail closed without sending a 9th native request.
    const reply2 = await sendAndReceive(client1, { id: 2, method: 'Accessibility.getFullAXTree' })
    const client2 = await connect(endpoint)
    const reply3 = await sendAndReceive(client2, { id: 3, method: 'Accessibility.getFullAXTree' })
    client1.close()
    client2.close()

    const survivingLease = acquireElectronDebugger(mockAsWebContents(mock))
    try {
      await proxy.stop()
      proxy = new CdpWsProxy(mockAsWebContents(mock), () => () => {})
      endpoint = await proxy.start()
      const client3 = await connect(endpoint)
      const reply4 = await sendAndReceive(client3, {
        id: 4,
        method: 'Accessibility.getFullAXTree'
      })
      client3.close()
      expect(JSON.stringify(reply4)).not.toContain('••••••••••••')
    } finally {
      survivingLease.release()
    }

    expect(nativeDescribeCount).toBe(8)
    expect(JSON.stringify(reply2)).not.toContain('••••••••••••')
    expect(JSON.stringify(reply3)).not.toContain('••••••••••••')
  })
})
