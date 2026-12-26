import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withLocalWslMovedChatIds } from './wsl-moved-local-chat-ids'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** Chat ids that array spreads, concats and slices copied while `run` was pending. */
async function countCopiedChatIds(run: () => Promise<unknown>): Promise<number> {
  let copied = 0
  const count = (list: unknown) => {
    if (Array.isArray(list) && list[0] === 'chat-0') {
      copied += list.length
    }
  }
  // Plain assignment: a vi.spyOn mock spreads its own arguments, so it would recurse here.
  const { concat, slice, [Symbol.iterator]: iterate } = Array.prototype
  const patched = {
    concat(this: unknown[], ...args: unknown[]) {
      count(this)
      args.forEach(count)
      return Reflect.apply(concat, this, args)
    },
    slice(this: unknown[], start?: number, end?: number) {
      count(this)
      return Reflect.apply(slice, this, [start, end])
    },
    [Symbol.iterator](this: unknown[]) {
      count(this)
      return Reflect.apply(iterate, this, [])
    }
  }
  try {
    Object.assign(Array.prototype, patched)
    await run()
  } finally {
    Object.assign(Array.prototype, { concat, slice, [Symbol.iterator]: iterate })
  }
  return copied
}

// STA-34834 (#79387) scanned the projects and copied every earlier id for each saved chat at startup.
it.each([200, 2000])('groups %i chats without rescanning projects or copying ids', async (size) => {
  let reads = 0
  const projects = Array.from({ length: 100 }, (_, index) => ({
    kind: 'repo' as const,
    get id() {
      reads++
      return String(index)
    },
    displayName: 'repo',
    path: 'C:/repo',
    distro: 'Ubuntu'
  }))
  const saved = Array.from({ length: size }, (_, index) => ({
    sessionId: `chat-${index}`,
    location: { executionHostId: 'local' as const, workspaceId: '99::C:/repo' }
  }))
  let result: Awaited<ReturnType<typeof withLocalWslMovedChatIds>> = []
  const copied = await countCopiedChatIds(async () => {
    result = await withLocalWslMovedChatIds(projects, async () => ({ saved, deletedIds: [] }))
  })
  // 100 to index the projects, one to output the matched project.
  expect(reads).toBe(101)
  expect(copied).toBe(0)
  expect(result[99].localChatIds).toHaveLength(size)
})
