import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserError } from '../../browser-error'
import { CdpWsProxy } from '../transport/cdp-ws-proxy'
import {
  connect,
  createMockWebContents,
  mockAsWebContents,
  sendAndReceive,
  type MockWebContents
} from '../transport/cdp-ws-proxy-test-harness'
import { maskPasswordAxTreeResult } from './password-ax-mask'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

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
  if (!isPlainRecord(container) || !Array.isArray(container.nodes)) {
    throw new Error('Expected nodes array')
  }
  return container.nodes.filter(isPlainRecord)
}

function readAxField(node: Record<string, unknown> | undefined, field: 'value' | 'name'): unknown {
  if (!node) {
    return undefined
  }
  const prop = node[field]
  return isPlainRecord(prop) ? prop.value : undefined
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
})
