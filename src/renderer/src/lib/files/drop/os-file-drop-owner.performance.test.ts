// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createOsFileDropSequence, useOsFileDropOwner } from './use-os-file-drop-owner'

afterEach(() => vi.unstubAllGlobals())

function mountDropOwner(onDrop: (paths: string[], fileCount: number) => Promise<void>) {
  const root = document.createElement('div')
  const sequence = createOsFileDropSequence()
  const ownerRef = { current: null }
  const hook = renderHook(() =>
    useOsFileDropOwner(ownerRef, {
      consumer: 'local-chat',
      sequence,
      keepFileByPath: () => true,
      onDrop: ({ paths }, { filesByPath }) => onDrop(paths, filesByPath?.size ?? 0)
    })
  )
  hook.result.current(root)
  return {
    sequence,
    drop(index: number) {
      const files = Array.from(
        { length: 10 },
        (_, id) => new File(['image'], `image-${index}-${id}.png`)
      )
      const event = new Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperties(event, {
        dataTransfer: { value: { types: ['Files'], files } },
        isTrusted: { value: true }
      })
      root.dispatchEvent(event)
    },
    detach() {
      hook.result.current(null)
      hook.unmount()
    }
  }
}

it.each([100, 1000])(
  'bounds File handles across %i drops queued behind a stalled delivery',
  async (count) => {
    vi.stubGlobal('api', {
      fs: {
        getPathForFile: (file: File) => `/fixture/${file.name}`,
        prepareDroppedPaths: async ({ paths }: { paths: string[] }) => ({ paths, failures: [] })
      }
    })
    const blocked = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const deliver = vi.fn(async (_paths: string[], _files: number) => {
      if (deliver.mock.calls.length === 1) {
        started.resolve()
        await blocked.promise
      }
    })
    const first = mountDropOwner(deliver)
    let detached = false
    try {
      first.drop(0)
      await started.promise
      for (let index = 1; index <= count; index++) {
        first.drop(index)
      }
      expect(deliver.mock.calls).toHaveLength(1)
      blocked.resolve()
      await first.sequence.deliveryTail
      expect(deliver.mock.calls).toHaveLength(count + 1)
      expect(deliver.mock.calls.flatMap(([paths]) => paths)).toHaveLength((count + 1) * 10)
      expect(deliver.mock.calls.map(([, files]) => files).filter(Boolean)).toEqual([1, 1])
      first.detach()
      detached = true
    } finally {
      blocked.resolve()
      if (!detached) {
        first.detach()
      }
    }
  }
)

it('releases queued File handles when their pane detaches', async () => {
  const metadata = Promise.withResolvers<void>()
  vi.stubGlobal('api', {
    fs: {
      getPathForFile: (file: File) => `/fixture/${file.name}`,
      prepareDroppedPaths: async ({ paths }: { paths: string[] }) => {
        if (paths[0]?.startsWith('/fixture/image-0-')) {
          await metadata.promise
        }
        return { paths, failures: [] }
      }
    }
  })
  const deliver = vi.fn(async () => {})
  const first = mountDropOwner(deliver)
  first.drop(0)
  first.drop(0)
  first.detach()
  const successor = mountDropOwner(deliver)
  try {
    successor.drop(1)
    await successor.sequence.deliveryTail
    expect(deliver.mock.calls).toHaveLength(1)
    expect(deliver).toHaveBeenCalledWith(expect.any(Array), 1)
  } finally {
    successor.detach()
    metadata.resolve()
    await first.sequence.deliveryTail
  }
})
