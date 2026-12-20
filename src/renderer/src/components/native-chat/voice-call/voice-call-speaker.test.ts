// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSystemVoiceCallSpeaker } from './voice-call-speaker'

type FakeUtterance = {
  text: string
  lang: string
  voice: SpeechSynthesisVoice | null
  onend: (() => void) | null
  onerror: (() => void) | null
}

function voice(name: string, lang: string, localService: boolean): SpeechSynthesisVoice {
  return {
    name,
    lang,
    localService,
    default: false,
    voiceURI: name
  }
}

describe('createSystemVoiceCallSpeaker', () => {
  const spoken: FakeUtterance[] = []
  let availableVoices: SpeechSynthesisVoice[] = []
  const origSpeechSynthesis = window.speechSynthesis
  const origUtterance = globalThis.SpeechSynthesisUtterance

  beforeEach(() => {
    spoken.length = 0
    availableVoices = []
    class MockUtterance {
      text: string
      lang = ''
      voice: SpeechSynthesisVoice | null = null
      onend: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(text: string) {
        this.text = text
      }
    }
    Reflect.set(globalThis, 'SpeechSynthesisUtterance', MockUtterance)
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        getVoices: () => availableVoices,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        cancel: vi.fn(),
        speak: (utterance: FakeUtterance) => {
          spoken.push(utterance)
          utterance.onend?.()
        }
      }
    })
  })

  afterEach(() => {
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: origSpeechSynthesis
    })
    globalThis.SpeechSynthesisUtterance = origUtterance
  })

  it('uses a matching local voice and never selects a network voice', async () => {
    availableVoices = [voice('Cloud US', 'en-US', false), voice('Local US', 'en-US', true)]
    const speaker = createSystemVoiceCallSpeaker()
    await speaker.speak('Hello there.', new AbortController().signal, 'en-US')
    expect(spoken).toHaveLength(1)
    expect(spoken[0]?.voice?.name).toBe('Local US')
    expect(spoken[0]?.voice?.localService).toBe(true)
  })

  it('refuses playback when only nonlocal voices match the language', async () => {
    availableVoices = [voice('Cloud FR', 'fr-FR', false)]
    const speaker = createSystemVoiceCallSpeaker()
    await speaker.speak('Bonjour tout le monde.', new AbortController().signal, 'fr-FR')
    expect(spoken).toHaveLength(0)
  })
})
