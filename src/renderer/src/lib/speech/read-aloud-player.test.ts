// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { startReadingAloud, stopReadingAloud } from './read-aloud-player'

const voice = { voiceURI: 'a', name: 'A', lang: 'en-US', default: true, localService: true }
const synth = {
  getVoices: () => [voice],
  speak: vi.fn(),
  cancel: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn()
}

function closableSource(key: string) {
  const watchers = new Set<() => void>()
  return {
    watchers,
    source: {
      key,
      onRetired: (stop: () => void) => {
        watchers.add(stop)
        return () => void watchers.delete(stop)
      }
    }
  }
}

beforeEach(() => {
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(readonly text: string) {}
    }
  )
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth })
  stopReadingAloud()
  vi.clearAllMocks()
})

it('never starts speaking a reply whose chat closed while voices loaded', async () => {
  const chat = closableSource('chat')
  startReadingAloud('chat:1', 'Hello.', { source: chat.source })
  chat.watchers.forEach((stop) => stop())
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(synth.speak).not.toHaveBeenCalled()
  expect(chat.watchers.size).toBe(0)
})

it('lets go of a chat once another reply replaces its reading', async () => {
  const first = closableSource('first')
  const second = closableSource('second')
  startReadingAloud('chat:1', 'One.', { source: first.source })
  startReadingAloud('chat:2', 'Two.', { source: second.source })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(first.watchers.size).toBe(0)
  synth.cancel.mockClear()
  stopReadingAloud('first')
  expect(synth.cancel).not.toHaveBeenCalled()
  stopReadingAloud('second')
  expect(synth.cancel).toHaveBeenCalledOnce()
})
