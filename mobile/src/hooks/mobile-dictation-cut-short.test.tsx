// Words a dictation was cut short on (leaving the app, the host's audio limit) must never send on their own.
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type {
  DictationCapture,
  DictationCaptureChunk
} from '../platform/audio-capture/dictation-capture-contract'

type Seam = {
  appStateHandlers: Set<(state: string) => void>
  chunkHandlers: Set<(chunk: DictationCaptureChunk) => void>
  tail: Uint8Array | null
}

const seam = vi.hoisted((): Seam => ({
  appStateHandlers: new Set(),
  chunkHandlers: new Set(),
  tail: null
}))

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_type: string, handler: (state: string) => void) => {
      seam.appStateHandlers.add(handler)
      return { remove: () => seam.appStateHandlers.delete(handler) }
    }
  },
  Platform: { OS: 'ios' }
}))

vi.mock('../platform/audio-capture/dictation-capture', () => {
  const capture: DictationCapture = {
    open: async () => ({ ok: true }),
    begin: () => true,
    // Page capture reads once more as it ends and may deliver audio.
    end: async () => {
      const tail = seam.tail
      seam.tail = null
      if (tail !== null) {
        for (const handler of seam.chunkHandlers) {
          handler({ data: tail, droppedBytes: 0 })
        }
      }
    },
    release: () => {},
    onChunk: (handler) => {
      seam.chunkHandlers.add(handler)
      return { remove: () => seam.chunkHandlers.delete(handler) }
    },
    onInterruption: () => ({ remove: () => {} })
  }
  return { useDictationCapture: () => capture }
})

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))

import { useMobileDictation, type UseMobileDictationResult } from './use-mobile-dictation'

type ChunkReply = { audioLimitReached?: boolean }

async function pump(rpc: FakeRpcClient, chunkReply: ChunkReply = {}): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    for (const request of rpc.requests.splice(0)) {
      request.resolve(
        rpcSuccess(
          'desktop',
          request.method === 'speech.dictation.finish'
            ? { text: 'what was heard' }
            : request.method === 'speech.dictation.chunk'
              ? chunkReply
              : {}
        )
      )
    }
    await Promise.resolve()
    await Promise.resolve()
  }
}

const held: { dictation: UseMobileDictationResult | null } = { dictation: null }

function dictation(): UseMobileDictationResult {
  const current = held.dictation
  if (current === null) {
    throw new Error('nothing mounted')
  }
  return current
}

function mount(rpc: FakeRpcClient, partials: boolean[]): void {
  function Probe(): null {
    held.dictation = useMobileDictation({
      client: rpc,
      enabled: true,
      onTranscript: (_text, heard) => partials.push(heard.partial)
    })
    return null
  }
  act(() => {
    create(createElement(Probe))
  })
}

async function start(rpc: FakeRpcClient): Promise<void> {
  await act(async () => {
    const started = dictation().start()
    await pump(rpc)
    await started
  })
}

describe('words a dictation was cut short on', () => {
  it('marks a dictation that leaving the app ended, unlike one the user stopped', async () => {
    const rpc = createFakeRpcClient()
    const partials: boolean[] = []
    mount(rpc, partials)
    await start(rpc)
    await act(async () => {
      void dictation().stop()
      await pump(rpc)
    })
    await start(rpc)
    await act(async () => {
      seam.appStateHandlers.forEach((handler) => handler('background'))
      await pump(rpc)
    })
    expect(partials).toEqual([false, true])
  })

  it("marks a dictation whose last audio, sent while finishing, met the host's audio limit", async () => {
    const rpc = createFakeRpcClient()
    const partials: boolean[] = []
    mount(rpc, partials)
    await start(rpc)
    seam.tail = Uint8Array.from([7, 8, 9, 10])
    await act(async () => {
      const stopped = dictation().stop()
      await pump(rpc, { audioLimitReached: true })
      await stopped
    })
    expect(partials).toEqual([true])
  })
})
