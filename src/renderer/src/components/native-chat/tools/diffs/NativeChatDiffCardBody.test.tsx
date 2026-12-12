// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type * as PierreDiffsReact from '@pierre/diffs/react'
import { editFilesFromToolPair } from '../../../../../../shared/native-chat/tools/native-chat-edit-normalize'

const started = vi.hoisted(() => ({ pools: 0, diffs: 0 }))

// Never ready: the WASM is still loading.
vi.mock('@/lib/syntax-highlighting/pierre-highlights-loader', () => ({
  isPierreHighlightsReady: () => false,
  subscribePierreHighlightsReady: () => () => {},
  ensurePierreHighlightsLoaded: () => new Promise<void>(() => {})
}))
vi.mock('@pierre/diffs/worker', () => ({
  WorkerPoolManager: class {
    constructor() {
      started.pools += 1
    }
    terminate(): void {}
  }
}))
vi.mock('@pierre/diffs/worker/worker.js?worker', () => ({ default: class {} }))
vi.mock('@pierre/diffs/react', async (importOriginal) => ({
  ...(await importOriginal<typeof PierreDiffsReact>()),
  FileDiff: () => {
    started.diffs += 1
    return null
  }
}))

const { default: NativeChatDiffCardBody } = await import('./NativeChatDiffCardBody')

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.replaceChildren()
})

it('starts neither the worker pool nor Pierre for a large diff before the highlighter is initialized', () => {
  // Over the 4,000-character pool threshold; pool workers fill the page's shared highlighter.
  const lines = (tag: string): string =>
    Array.from(
      { length: 80 },
      (_, index) => `export const ${tag}${index} = '${'x'.repeat(40)}'`
    ).join('\n')
  const [file] = editFilesFromToolPair({
    name: 'Edit',
    input: {
      file_path: '/repo/src/big.ts',
      old_string: lines('before'),
      new_string: lines('after')
    },
    result: { output: 'The file was updated successfully.', isError: false }
  })!
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root?.render(<NativeChatDiffCardBody file={file!} />))

  expect(started).toEqual({ pools: 0, diffs: 0 })
  expect(container.querySelector('[data-native-chat-code-content]')).not.toBeNull()
})
