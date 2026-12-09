import { describe, expect, it } from 'vitest'
import { walkTree, type AXNode, type SnapshotEntry } from './snapshot-ax-tree-walk'

function walk(nodes: AXNode[]): SnapshotEntry[] {
  const entries: SnapshotEntry[] = []
  let ref = 1
  walkTree(nodes[0], new Map(nodes.map((n) => [n.nodeId, n])), 0, entries, () => ref++)
  return entries
}

function axNode(
  nodeId: string,
  role: string,
  name?: string,
  backendDOMNodeId?: number,
  childIds?: string[]
): AXNode {
  return {
    nodeId,
    role: { type: 'role', value: role },
    ...(name === undefined ? {} : { name: { type: 'computedString', value: name } }),
    ...(backendDOMNodeId === undefined ? {} : { backendDOMNodeId }),
    ...(childIds ? { childIds } : {})
  }
}

describe('walkTree', () => {
  it('gives unlabeled interactive controls a ref', () => {
    expect(
      walk([
        axNode('1', 'RootWebArea', undefined, undefined, ['2', '3', '4']),
        axNode('2', 'textbox', undefined, 20),
        axNode('3', 'button', '', 30),
        axNode('4', 'heading', '', 40)
      ])
    ).toEqual([
      { ref: '@e1', role: 'text input', name: '(unlabeled)', backendDOMNodeId: 20, depth: 0 },
      { ref: '@e2', role: 'button', name: '(unlabeled)', backendDOMNodeId: 30, depth: 0 }
    ])
  })

  it('keeps the content of unlabeled editors and combobox wrappers', () => {
    expect(
      walk([
        axNode('1', 'RootWebArea', undefined, undefined, ['2', '4']),
        axNode('2', 'textbox', '', 20, ['3']),
        axNode('3', 'StaticText', 'const x = 1', 30),
        axNode('4', 'combobox', '', 40, ['5']),
        axNode('5', 'textbox', 'Search', 50)
      ])
    ).toEqual([
      { ref: '@e1', role: 'text input', name: '(unlabeled)', backendDOMNodeId: 20, depth: 0 },
      { ref: '', role: 'text', name: 'const x = 1', backendDOMNodeId: 30, depth: 1 },
      { ref: '@e2', role: 'combobox', name: '(unlabeled)', backendDOMNodeId: 40, depth: 0 },
      { ref: '@e3', role: 'text input', name: 'Search', backendDOMNodeId: 50, depth: 1 }
    ])
  })
})
