import { expect, it } from 'vitest'
import { readFullAxTree } from './full-ax-tree-read'

type Tree = Record<string, string[]>

function page(tree: Tree, whole: string[]) {
  const node = (nodeId: string) => ({ nodeId, childIds: tree[nodeId] ?? [] })
  return async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    if (method === 'Accessibility.getRootAXNode') {
      return { node: node('root') }
    }
    if (method === 'Accessibility.getChildAXNodes') {
      const id = String(params.id)
      if (id === 'gone') {
        throw new Error('Invalid ID')
      }
      return { nodes: (tree[id] ?? []).filter((child) => child !== 'lost').map(node) }
    }
    return { nodes: whole.map(node) }
  }
}

it.each<[string, Tree, string[]]>([
  [
    'keeps the order of the whole read',
    { root: ['a', 'b'], a: ['a1', 'a2'], b: ['b1'], a1: ['x'] },
    ['root', 'a', 'b', 'a1', 'a2', 'b1', 'x']
  ],
  ['reads the page whole when a node is removed', { root: ['gone'], gone: ['x'] }, ['fresh']],
  ['reads the page whole when a child is missing', { root: ['a', 'lost'] }, ['fresh']]
])('%s', async (_what, tree, expected) => {
  const reply = await readFullAxTree(page(tree, ['fresh']), {}, () => false)
  expect(reply).toEqual({
    nodes: expected.map((nodeId) => ({ nodeId, childIds: tree[nodeId] ?? [] }))
  })
})
