import { afterEach, expect, it } from 'vitest'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { shouldShowPasteFilesAction } from './file-explorer-row-action-visibility'

function node(overrides: Partial<TreeNode> = {}): TreeNode {
  return {
    name: 'folder',
    path: '/repo/folder',
    relativePath: 'folder',
    isDirectory: true,
    depth: 0,
    operationOwner: { kind: 'local' },
    ...overrides
  }
}

afterEach(() => {
  delete (globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__
})

it('shows Paste for writable local and runtime folders', () => {
  expect(shouldShowPasteFilesAction(node())).toBe(true)
  expect(
    shouldShowPasteFilesAction(
      node({
        operationOwner: { kind: 'runtime', environmentId: 'env', executionHostId: 'runtime:env' }
      })
    )
  ).toBe(true)
})

it('hides Paste for read-only runtimes, unresolved owners and direct SSH', () => {
  expect(
    shouldShowPasteFilesAction(
      node({
        operationOwner: {
          kind: 'runtime',
          environmentId: 'env',
          executionHostId: 'runtime:env',
          readOnly: true
        }
      })
    )
  ).toBe(false)
  expect(shouldShowPasteFilesAction(node({ operationOwner: { kind: 'unresolved' } }))).toBe(false)
  expect(
    shouldShowPasteFilesAction(node({ operationOwner: { kind: 'ssh', connectionId: 'ssh-1' } }))
  ).toBe(false)
  expect(shouldShowPasteFilesAction(node({ operationOwner: undefined }))).toBe(false)
})

it('hides Paste under a folder link that leaves the project', () => {
  expect(shouldShowPasteFilesAction(node({ outsideProject: true }))).toBe(false)
})

it('hides Paste on the web client', () => {
  ;(globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__ = true
  expect(shouldShowPasteFilesAction(node())).toBe(false)
})
