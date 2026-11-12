// Leaving the app takes the microphone, so dictation finishes early; those words must never send on their own.
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { DictationCapture } from '../platform/audio-capture/dictation-capture-contract'

const appState = vi.hoisted(() => ({ handlers: new Set<(state: string) => void>() }))

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_type: string, handler: (state: string) => void) => {
      appState.handlers.add(handler)
      return { remove: () => appState.handlers.delete(handler) }
    }
  },
  Platform: { OS: 'ios' }
}))

vi.mock('../platform/audio-capture/dictation-capture', () => {
  const capture: DictationCapture = {
    open: async () => ({ ok: true }),
    begin: () => true,
    end: async () => {},
    release: () => {},
    onChunk: () => ({ remove: () => {} }),
    onInterruption: () => ({ remove: () => {} })
  }
  return { useDictationCapture: () => capture }
})

vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))

import { useMobileDictation, type UseMobileDictationResult } from './use-mobile-dictation'

async function pump(rpc: FakeRpcClient): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    for (const request of rpc.requests.splice(0)) {
      request.resolve(
        rpcSuccess(
          'desktop',
          request.method === 'speech.dictation.finish' ? { text: 'what was heard' } : {}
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

function leave(state: string): void {
  appState.handlers.forEach((handler) => handler(state))
}

describe('leaving the app while dictating', () => {
  it("marks the words of a dictation it cut short, unlike one the user stopped, so they can't send on their own", async () => {
    const rpc = createFakeRpcClient()
    const partials: boolean[] = []
    mount(rpc, partials)
    for (const end of [() => void dictation().stop(), () => leave('background')]) {
      await act(async () => {
        const started = dictation().start()
        await pump(rpc)
        await started
      })
      await act(async () => {
        end()
        await pump(rpc)
      })
    }
    expect(partials).toEqual([false, true])
  })
})
