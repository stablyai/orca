import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as FolderContextFile from './acp-folder-context-file'

// The write stays in flight until the test resolves it, so the abort lands mid-placement.
const mocks = vi.hoisted(() => ({
  gate: null as null | {
    promise: Promise<'published' | 'untouched' | 'raced'>
    resolve: (value: 'published' | 'untouched' | 'raced') => void
    started: boolean
  }
}))
vi.mock('./acp-folder-context-file', async (importOriginal) => {
  const actual = await importOriginal<typeof FolderContextFile>()
  return {
    ...actual,
    writeFolderContextFileResolved: (
      ...args: Parameters<typeof actual.writeFolderContextFileResolved>
    ) => {
      if (mocks.gate) {
        mocks.gate.started = true
        return mocks.gate.promise
      }
      return actual.writeFolderContextFileResolved(...args)
    }
  }
})

import { deliverVibeInstructions } from './acp-instructions-vibe'

let dir = ''
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vibe-hook-'))
})
afterEach(async () => {
  mocks.gate = null
  await rm(dir, { recursive: true, force: true })
})

const launchFor = async (text: string) => {
  const delivered = await deliverVibeInstructions.launch({
    text,
    file: async () => '',
    folder: async () => '',
    emptyFolder: async () => '',
    env: {},
    cwd: dir,
    version: null
  })
  if (!delivered?.aroundSessionOpen) {
    throw new Error('vibe delivery must always return aroundSessionOpen')
  }
  return delivered
}

it('an abort mid-write holds the slot until the detached write settles, then cleans up', async () => {
  let resolveWrite!: (value: 'published' | 'untouched' | 'raced') => void
  const gate = {
    promise: new Promise<'published' | 'untouched' | 'raced'>((resolve) => {
      resolveWrite = resolve
    }),
    resolve: (value: 'published' | 'untouched' | 'raced') => resolveWrite(value),
    started: false
  }
  mocks.gate = gate
  const launch = await launchFor('rules')
  const controller = new AbortController()
  const hookPromise = launch.aroundSessionOpen!(dir, controller.signal)
  // Wait until the placement write is in flight, then abort.
  for (let attempt = 0; attempt < 100 && !gate.started; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(gate.started).toBe(true)
  controller.abort(new Error('stop'))
  await expect(hookPromise).rejects.toThrow('stop')
  // One-shot gate: the second open's own write must be real, so an early release would let it
  // complete within the window below and fail the assertion.
  mocks.gate = null
  let secondOpened = false
  const second = await launchFor('second rules')
  const secondPromise = second.aroundSessionOpen!(dir).then((undo) => {
    secondOpened = true
    return undo
  })
  // The slot chain is still held while the detached write is pending: the second open waits.
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(secondOpened).toBe(false)
  // The detached write lands; the cleanup removes its block, releases, and the second open runs.
  resolveWrite('published')
  await vi.waitFor(() => expect(secondOpened).toBe(true), { timeout: 2_000 })
  const undo = await secondPromise
  await undo()
})

it('refuses the open when the placement lost every race to a concurrent saver', async () => {
  let resolveWrite!: (value: 'published' | 'untouched' | 'raced') => void
  const gate = {
    promise: new Promise<'published' | 'untouched' | 'raced'>((resolve) => {
      resolveWrite = resolve
    }),
    resolve: (value: 'published' | 'untouched' | 'raced') => resolveWrite(value),
    started: false
  }
  mocks.gate = gate
  const launch = await launchFor('rules')
  const hookPromise = launch.aroundSessionOpen!(dir)
  for (let attempt = 0; attempt < 100 && !gate.started; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(gate.started).toBe(true)
  resolveWrite('raced')
  await expect(hookPromise).rejects.toThrow('save landed on every pass')
})
