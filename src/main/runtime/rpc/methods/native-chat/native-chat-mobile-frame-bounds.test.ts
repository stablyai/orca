import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { SubscribeNativeChatTranscriptArgs } from '../../../../native-chat/transcript-watching/transcript-watch-contract'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import { HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { NATIVE_CHAT_METHODS } from './native-chat'

const watched = vi.hoisted((): { args: SubscribeNativeChatTranscriptArgs | null } => ({
  args: null
}))

vi.mock('../../../../native-chat/transcript-watch', () => ({
  subscribeNativeChatTranscript: async (args: SubscribeNativeChatTranscriptArgs) => {
    watched.args = args
    return { watching: true, unsubscribe: () => {} }
  }
}))

const TEXT_CHARS = 60_000
const METHODS = eraseRpcMethods(NATIVE_CHAT_METHODS)
const dirs: string[] = []

afterEach(() => {
  watched.args = null
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function claudeTranscript(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'native-chat-frame-bounds-'))
  dirs.push(dir)
  const path = join(dir, 'session.jsonl')
  const lines = Array.from({ length: count }, (_, index) =>
    JSON.stringify({
      type: 'assistant',
      uuid: `row-${index}`,
      timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(TEXT_CHARS) }] }
    })
  )
  writeFileSync(path, `${lines.join('\n')}\n`)
  return path
}

function mobile(): RpcContext {
  return { runtime: new OrcaRuntimeService(), clientKind: 'mobile', connectionId: 'c1' }
}

function runtimeClient(): RpcContext {
  return { runtime: new OrcaRuntimeService(), clientKind: 'runtime', connectionId: 'c1' }
}

type Frame = {
  type: string
  messages?: NativeChatMessage[]
  hasMore?: boolean
  beforeOffset?: number
}

async function readPage(
  transcriptPath: string,
  sourceOrder: boolean,
  beforeOffset?: number
): Promise<Frame> {
  const read = METHODS.find((method) => method.name === 'nativeChat.readSession')
  if (!read || 'stream' in read) {
    throw new Error('nativeChat.readSession missing')
  }
  const params = { agent: 'claude', sessionId: 's', transcriptPath, limit: 40, beforeOffset }
  const capabilities = sourceOrder ? { transcriptSourceOrder: 1 } : {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a readable transcript yields a page.
  return (await read.handler({ ...params, capabilities }, mobile())) as Frame
}

async function stream(params: Record<string, unknown>, context: RpcContext): Promise<Frame[]> {
  const method = METHODS.find((candidate) => candidate.name === 'nativeChat.subscribe')
  if (!method || !('stream' in method)) {
    throw new Error('nativeChat.subscribe missing')
  }
  const frames: Frame[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler emits transcript frames.
  await method.handler(params, context, (frame) => frames.push(frame as Frame))
  return frames
}

function subscribe(
  sourceOrder: boolean,
  resumeAfter?: { id: string; transcriptOrder: number; timestamp: number | null }
): Promise<Frame[]> {
  const capabilities = sourceOrder ? { transcriptSourceOrder: 1 } : {}
  return stream({ agent: 'claude', sessionId: 's', capabilities, resumeAfter }, mobile())
}

function subscribeOpenCode(capabilities: Record<string, 1>): Promise<Frame[]> {
  return stream({ agent: 'opencode', sessionId: 's', capabilities }, runtimeClient())
}

// The size the mobile shell checks: the whole frame inside its bridge event envelope.
function bridgeEventBytes(frame: Frame): number {
  return Buffer.byteLength(
    JSON.stringify({ v: 1, type: 'event', id: 'stream-1', seq: 1, payload: frame })
  )
}

function row(index: number): NativeChatMessage {
  return {
    id: `row-${index}`,
    role: 'assistant',
    blocks: [{ type: 'text', text: 'x'.repeat(TEXT_CHARS) }],
    timestamp: 1_700_000_000_000 + index,
    source: 'transcript',
    transcriptOrder: index * 100_000
  }
}

describe('nativeChat mobile frame bounds', () => {
  it('bounds a mobile Claude snapshot whose cursor pages back to every row', async () => {
    const transcriptPath = claudeTranscript(40)
    const tail = await readPage(transcriptPath, true)
    expect(tail.messages).toHaveLength(40)
    const frames = await subscribe(true)
    watched.args?.onInitialSnapshot?.(tail.messages ?? [], false, tail.beforeOffset ?? 0)

    const [snapshot] = frames
    expect(snapshot).toMatchObject({ type: 'snapshot', hasMore: true })
    expect(bridgeEventBytes(snapshot)).toBeLessThanOrEqual(MOBILE_BRIDGE_MAX_FRAME_BYTES)
    const older = await readPage(transcriptPath, true, snapshot.beforeOffset)
    expect([...(older.messages ?? []), ...(snapshot.messages ?? [])].map((row) => row.id)).toEqual(
      Array.from({ length: 40 }, (_, index) => `row-${index}`)
    )
    expect(older.hasMore).toBe(false)
  })

  it('leaves chunked readSession replies and cursorless snapshots whole', async () => {
    const transcriptPath = claudeTranscript(40)
    const legacy = await readPage(transcriptPath, false)
    expect(legacy.messages).toHaveLength(40)
    const frames = await subscribe(false)
    watched.args?.onInitialSnapshot?.(legacy.messages ?? [], false, legacy.beforeOffset ?? 0)
    expect(frames[0].messages).toEqual(legacy.messages)
  })

  it('splits mobile append bursts under the frame budget', async () => {
    const frames = await subscribe(false)
    const rows = Array.from({ length: 12 }, (_, index) => row(index))
    watched.args?.onAppend(rows)

    expect(frames.length).toBeGreaterThan(1)
    for (const frame of frames) {
      expect(bridgeEventBytes(frame)).toBeLessThanOrEqual(MOBILE_BRIDGE_MAX_FRAME_BYTES)
    }
    expect(frames.flatMap((frame) => frame.messages ?? [])).toEqual(rows)
  })

  it('keeps a large reconnect catch-up contiguous with the resume row', async () => {
    const rows = Array.from({ length: 13 }, (_, index) => row(index))
    const frames = await subscribe(true, {
      id: 'row-2',
      transcriptOrder: 200_000,
      timestamp: rows[2].timestamp!
    })
    watched.args?.onInitialSnapshot?.(rows, false, 0)

    expect(frames.length).toBeGreaterThan(1)
    expect(frames[0]).toMatchObject({
      type: 'snapshot',
      resumed: true,
      hasMore: true,
      beforeOffset: 200_000
    })
    expect(frames[0].messages?.[0].id).toBe('row-2')
    expect(frames.slice(1).every((frame) => frame.type === 'appended')).toBe(true)
    for (const frame of frames) {
      expect(bridgeEventBytes(frame)).toBeLessThanOrEqual(MOBILE_BRIDGE_MAX_FRAME_BYTES)
    }
    expect(frames.flatMap((frame) => frame.messages ?? [])).toEqual(rows.slice(2))
  })

  it('only offers in-place updates to clients that ask for them', async () => {
    await subscribeOpenCode({})
    expect(watched.args?.onUpdate).toBeUndefined()
  })

  it('splits in-place updates under the remote frame budget', async () => {
    const frames = await subscribeOpenCode({ transcriptInPlaceUpdates: 1 })
    const rows = Array.from({ length: 6 }, (_, index) => ({
      ...row(index),
      blocks: [{ type: 'text' as const, text: 'x'.repeat(600_000) }]
    }))
    const huge = { ...row(6), blocks: [{ type: 'text' as const, text: 'x'.repeat(5_000_000) }] }
    watched.args?.onUpdate?.([...rows, huge])

    expect(frames.length).toBeGreaterThan(1)
    for (const frame of frames) {
      expect(frame.type).toBe('updated')
      expect(Buffer.byteLength(JSON.stringify(frame.messages))).toBeLessThanOrEqual(
        HISTORY_PAGE_CONTENT_BUDGET_BYTES
      )
    }
    const sent = frames.flatMap((frame) => frame.messages ?? [])
    expect(sent.slice(0, -1)).toEqual(rows)
    expect(sent.at(-1)).toMatchObject({ id: 'row-6', role: 'assistant' })
  })

  it('keeps appended oversized rows as the system placeholder', async () => {
    const frames = await subscribeOpenCode({ transcriptInPlaceUpdates: 1 })
    const huge = { ...row(6), blocks: [{ type: 'text' as const, text: 'x'.repeat(5_000_000) }] }
    watched.args?.onAppend([huge])

    const sent = frames.flatMap((frame) => frame.messages ?? [])
    expect(sent).toMatchObject([{ id: 'row-6', role: 'system' }])
  })

  it('delivers a lone row that fits the frame cap instead of a placeholder', async () => {
    // Mobile clips each text block to 64K chars, so a row this large needs many blocks.
    const big = {
      ...row(1),
      blocks: Array.from({ length: 10 }, () => ({
        type: 'text' as const,
        text: 'x'.repeat(62_000)
      }))
    }
    expect(bridgeEventBytes({ type: 'appended', messages: [big] })).toBeGreaterThan(600 * 1024)
    const frames = await subscribe(true)
    watched.args?.onInitialSnapshot?.([row(0), big], true, 0)
    watched.args?.onAppend([big])

    expect(frames.map((frame) => frame.messages?.map((message) => message.id))).toEqual([
      ['row-1'],
      ['row-1']
    ])
    for (const frame of frames) {
      expect(frame.messages).toEqual([big])
      expect(bridgeEventBytes(frame)).toBeLessThanOrEqual(MOBILE_BRIDGE_MAX_FRAME_BYTES)
    }
  })
})
