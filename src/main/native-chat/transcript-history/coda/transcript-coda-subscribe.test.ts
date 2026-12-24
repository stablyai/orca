import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { subscribeCodaNativeChatTranscript } from './transcript-coda-subscribe'

const readTailMock = vi.hoisted(() => vi.fn())
vi.mock('./transcript-coda', () => ({
  readCodaNativeChatTranscriptTail: (...args: unknown[]) => readTailMock(...args)
}))

let tempDir: string | undefined

afterEach(() => {
  vi.useRealTimers()
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = undefined
  }
})

function message(id: string, content: string): NativeChatMessage {
  return {
    id,
    blocks: [{ type: 'text', text: content }]
  } as unknown as NativeChatMessage
}

function tailResult(messages: NativeChatMessage[]) {
  return { messages, hasMore: false, beforeOffset: 0 }
}

it('sends a full-window append through onAppend, not onUpdate', async () => {
  vi.useFakeTimers()
  readTailMock.mockResolvedValueOnce(tailResult([message('m1', 'a'), message('m2', 'b')]))
  readTailMock.mockResolvedValueOnce(
    tailResult([message('m1', 'a'), message('m2', 'b'), message('m3', 'c')])
  )
  const snapshots: NativeChatMessage[][] = []
  const appends: NativeChatMessage[][] = []
  const updates: NativeChatMessage[][] = []
  const replaces: NativeChatMessage[][] = []
  const subscription = subscribeCodaNativeChatTranscript({
    agent: 'coda',
    sessionId: 'ses',
    onAppend: (appended) => appends.push(appended),
    onInitialSnapshot: (messages) => snapshots.push(messages),
    onUpdate: (updated) => updates.push(updated),
    onReplace: (replaced) => replaces.push(replaced)
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(snapshots).toHaveLength(1)
    expect(appends).toHaveLength(1)
    expect(appends[0]!.map((row) => row.id)).toEqual(['m3'])
    expect(updates).toHaveLength(0)
    expect(replaces).toHaveLength(0)
  } finally {
    subscription.unsubscribe()
  }
})

it('reports same-count content rewrites through onUpdate, not onAppend', async () => {
  vi.useFakeTimers()
  readTailMock.mockResolvedValueOnce(
    tailResult([message('m1', 'streaming'), message('m2', 'done')])
  )
  readTailMock.mockResolvedValueOnce(
    tailResult([message('m1', 'streaming'), message('m2', 'done and edited')])
  )
  const snapshots: NativeChatMessage[][] = []
  const appends: NativeChatMessage[][] = []
  const updates: NativeChatMessage[][] = []
  const replaces: NativeChatMessage[][] = []
  const subscription = subscribeCodaNativeChatTranscript({
    agent: 'coda',
    sessionId: 'ses',
    onAppend: (appended) => appends.push(appended),
    onInitialSnapshot: (messages) => snapshots.push(messages),
    onUpdate: (updated) => updates.push(updated),
    onReplace: (replaced) => replaces.push(replaced)
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(snapshots).toHaveLength(1)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.map((row) => row.id)).toEqual(['m2'])
    expect(appends).toHaveLength(0)
    expect(replaces).toHaveLength(0)
  } finally {
    subscription.unsubscribe()
  }
})

it('treats a slid fixed-size window as an append, not a replace', async () => {
  vi.useFakeTimers()
  readTailMock.mockResolvedValueOnce(tailResult([message('m1', 'a'), message('m2', 'b')]))
  readTailMock.mockResolvedValueOnce(tailResult([message('m2', 'b'), message('m3', 'c')]))
  const snapshots: NativeChatMessage[][] = []
  const appends: NativeChatMessage[][] = []
  const updates: NativeChatMessage[][] = []
  const replaces: NativeChatMessage[][] = []
  const subscription = subscribeCodaNativeChatTranscript({
    agent: 'coda',
    sessionId: 'ses',
    initialLimit: 2,
    onAppend: (appended) => appends.push(appended),
    onInitialSnapshot: (messages) => snapshots.push(messages),
    onUpdate: (updated) => updates.push(updated),
    onReplace: (replaced) => replaces.push(replaced)
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(snapshots).toHaveLength(1)
    expect(appends).toHaveLength(1)
    expect(appends[0]!.map((row) => row.id)).toEqual(['m3'])
    expect(updates).toHaveLength(0)
    expect(replaces).toHaveLength(0)
  } finally {
    subscription.unsubscribe()
  }
})

it('republishes the window when a mid-window row disappears', async () => {
  vi.useFakeTimers()
  readTailMock.mockResolvedValueOnce(
    tailResult([message('m1', 'a'), message('m2', 'b'), message('m3', 'c')])
  )
  readTailMock.mockResolvedValueOnce(tailResult([message('m1', 'a'), message('m3', 'c')]))
  const snapshots: NativeChatMessage[][] = []
  const appends: NativeChatMessage[][] = []
  const updates: NativeChatMessage[][] = []
  const replaces: NativeChatMessage[][] = []
  const subscription = subscribeCodaNativeChatTranscript({
    agent: 'coda',
    sessionId: 'ses',
    onAppend: (appended) => appends.push(appended),
    onInitialSnapshot: (messages) => snapshots.push(messages),
    onUpdate: (updated) => updates.push(updated),
    onReplace: (replaced) => replaces.push(replaced)
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(snapshots).toHaveLength(1)
    expect(replaces).toHaveLength(1)
    expect(appends).toHaveLength(0)
    expect(updates).toHaveLength(0)
  } finally {
    subscription.unsubscribe()
  }
})

it('republishes the window when rows shrink without any append', async () => {
  vi.useFakeTimers()
  readTailMock.mockResolvedValueOnce(tailResult([message('m1', 'a'), message('m2', 'b')]))
  readTailMock.mockResolvedValueOnce(tailResult([message('m2', 'b')]))
  const snapshots: NativeChatMessage[][] = []
  const appends: NativeChatMessage[][] = []
  const updates: NativeChatMessage[][] = []
  const replaces: NativeChatMessage[][] = []
  const subscription = subscribeCodaNativeChatTranscript({
    agent: 'coda',
    sessionId: 'ses',
    onAppend: (appended) => appends.push(appended),
    onInitialSnapshot: (messages) => snapshots.push(messages),
    onUpdate: (updated) => updates.push(updated),
    onReplace: (replaced) => replaces.push(replaced)
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(snapshots).toHaveLength(1)
    expect(replaces).toHaveLength(1)
    expect(appends).toHaveLength(0)
    expect(updates).toHaveLength(0)
  } finally {
    subscription.unsubscribe()
  }
})

it('appends normally after a replace instead of replacing again', async () => {
  vi.useFakeTimers()
  readTailMock.mockResolvedValueOnce(
    tailResult([message('m1', 'a'), message('m2', 'b'), message('m3', 'c')])
  )
  readTailMock.mockResolvedValueOnce(tailResult([message('m1', 'a'), message('m3', 'c')]))
  readTailMock.mockResolvedValueOnce(
    tailResult([message('m1', 'a'), message('m3', 'c'), message('m4', 'd')])
  )
  const snapshots: NativeChatMessage[][] = []
  const appends: NativeChatMessage[][] = []
  const updates: NativeChatMessage[][] = []
  const replaces: NativeChatMessage[][] = []
  const subscription = subscribeCodaNativeChatTranscript({
    agent: 'coda',
    sessionId: 'ses',
    onAppend: (appended) => appends.push(appended),
    onInitialSnapshot: (messages) => snapshots.push(messages),
    onUpdate: (updated) => updates.push(updated),
    onReplace: (replaced) => replaces.push(replaced)
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1_100)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(snapshots).toHaveLength(1)
    expect(replaces).toHaveLength(1)
    expect(appends).toHaveLength(1)
    expect(appends[0]!.map((row) => row.id)).toEqual(['m4'])
    expect(updates).toHaveLength(0)
  } finally {
    subscription.unsubscribe()
  }
})
