import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import {
  isPieceReadEvent,
  noteClientAccessibility,
  readFullAxTree,
  type AxTreePage
} from './full-ax-tree-read'

type Tree = Record<string, string[]>

const FRESH = { nodes: [{ nodeId: 'fresh' }] }

function openPage(tree: Tree, onRead: (id: string, debug: EventEmitter) => void): AxTreePage {
  const node = (nodeId: string) => ({ nodeId, childIds: tree[nodeId] ?? [] })
  const debug = Object.assign(new EventEmitter(), {
    isAttached: () => true,
    sendCommand: async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (method === 'Accessibility.getRootAXNode') {
        return { node: node('root') }
      }
      if (method === 'Accessibility.getChildAXNodes') {
        const id = String(params.id)
        onRead(id, debug)
        return { nodes: (tree[id] ?? []).filter((child) => child !== 'lost').map(node) }
      }
      return FRESH
    }
  })
  return { id: 1, isDestroyed: () => false, debugger: debug }
}

const read = (tree: Tree, onRead: (id: string, debug: EventEmitter) => void = () => {}) =>
  readFullAxTree(openPage(tree, onRead), {}, undefined, () => false)

it('keeps the order of the whole read', async () => {
  const tree = { root: ['a', 'b'], a: ['a1', 'a2'], b: ['b1'], a1: ['x'] }
  const order = ['root', 'a', 'b', 'a1', 'a2', 'b1', 'x']
  expect(await read(tree)).toMatchObject({ nodes: order.map((nodeId) => ({ nodeId })) })
})

it.each<[string, Tree, (id: string, debug: EventEmitter) => void]>([
  ['a child is missing', { root: ['a', 'lost'] }, () => {}],
  [
    'a node is removed',
    { root: ['gone'], gone: ['x'] },
    (id) => {
      if (id === 'gone') {
        throw new Error('Invalid ID')
      }
    }
  ],
  [
    'a node already read changes',
    { root: ['a'], a: ['x'] },
    (id, debug) => id === 'a' && debug.emit('message', {}, 'Accessibility.nodesUpdated', {}, '')
  ]
])('reads the page whole when %s', async (_what, tree, onRead) => {
  expect(await read(tree, onRead)).toEqual(FRESH)
})

// These events skip password masking, so a client must not see the ones Orca's own read causes.
it('claims change events only while it reads', async () => {
  const seen: boolean[] = []
  const page = openPage({ root: ['a'], a: ['x'] }, () => {
    seen.push(isPieceReadEvent(page, 'Accessibility.nodesUpdated'))
  })
  await readFullAxTree(page, {}, undefined, () => false)
  expect(seen).toEqual([true, true])
  expect(isPieceReadEvent(page, 'Accessibility.nodesUpdated')).toBe(false)
})

it('leaves accessibility off when the client turns it off during a read', async () => {
  const sent: string[] = []
  const page = openPage({ root: ['a'], a: ['x'] }, () =>
    noteClientAccessibility(page, 'Accessibility.disable')
  )
  const { sendCommand } = page.debugger
  page.debugger.sendCommand = (method, params) => {
    sent.push(method)
    return sendCommand(method, params)
  }
  expect(await readFullAxTree(page, {}, undefined, () => false)).toEqual(FRESH)
  expect(sent).not.toContain('Accessibility.enable')
})

it('ends its own events before a client starts watching nodes, and never after', async () => {
  const sent: string[] = []
  const page = openPage({ root: ['a'], a: ['x'] }, (id) => {
    if (id === 'root') {
      noteClientAccessibility(page, 'Accessibility.getChildAXNodes')?.(true)
      sent.push('client watches')
    }
  })
  const { sendCommand } = page.debugger
  page.debugger.sendCommand = (method, params) => {
    sent.push(method.replace('Accessibility.', ''))
    return sendCommand(method, params)
  }
  expect(await readFullAxTree(page, {}, undefined, () => false)).toEqual(FRESH)
  const whole = ['getFullAXTree']
  expect(sent.slice(2)).toEqual(['disable', 'enable', 'client watches', ...whole])
  sent.length = 0
  await readFullAxTree(page, {}, undefined, () => false)
  expect(sent).toEqual(whole)
})

it('keeps change events in Orca when Chromium refuses to end them', async () => {
  const page = openPage({ root: ['a'], a: ['x'] }, () => {})
  const { sendCommand } = page.debugger
  page.debugger.sendCommand = async (method, params) => {
    if (method === 'Accessibility.disable') {
      throw new Error('refused')
    }
    return sendCommand(method, params)
  }
  await readFullAxTree(page, {}, undefined, () => false)
  expect(isPieceReadEvent(page, 'Accessibility.nodesUpdated')).toBe(true)
})
