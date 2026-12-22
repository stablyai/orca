import { describe, expect, it } from 'vitest'
import { walkAXNodes, type AXNode, type SnapshotEntry } from './snapshot-ax-tree-walk'

function walk(nodes: AXNode[]): SnapshotEntry[] {
  const entries: SnapshotEntry[] = []
  let ref = 1
  walkAXNodes(nodes, 0, entries, () => ref++)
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

describe('walkAXNodes', () => {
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

  it('keeps interactive descendants inside headings without duplicating heading text', () => {
    expect(
      walk([
        axNode('1', 'RootWebArea', undefined, undefined, ['2', '4', '7']),
        axNode('2', 'heading', 'Plain Heading', 20, ['3']),
        axNode('3', 'StaticText', 'Plain Heading', 21),
        axNode('4', 'heading', 'Article Title', 40, ['5']),
        axNode('5', 'link', 'Article Title', 41, ['6']),
        axNode('6', 'StaticText', 'Article Title', 42),
        axNode('7', 'heading', 'FAQ Question', 70, ['8']),
        axNode('8', 'generic', undefined, 71, ['9']),
        axNode('9', 'button', 'FAQ Question', 72)
      ])
    ).toEqual([
      { ref: '', role: 'heading', name: 'Plain Heading', backendDOMNodeId: 20, depth: 0 },
      { ref: '', role: 'heading', name: 'Article Title', backendDOMNodeId: 40, depth: 0 },
      { ref: '@e1', role: 'link', name: 'Article Title', backendDOMNodeId: 41, depth: 1 },
      { ref: '', role: 'heading', name: 'FAQ Question', backendDOMNodeId: 70, depth: 0 },
      { ref: '@e2', role: 'button', name: 'FAQ Question', backendDOMNodeId: 72, depth: 1 }
    ])
  })
})
