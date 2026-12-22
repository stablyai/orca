import { expect, it, vi } from 'vitest'
import { speechLocaleFor } from './dictation-language-choice'
import { createNativeSpeechServer, type NativeSpeechEngine } from './native-speech'

function fakeEngine(language: string): NativeSpeechEngine {
  return {
    availability: vi.fn(async (language: string) => ({
      status: 'ready' as const,
      locale: language
    })),
    start: vi.fn(async (language: string) => ({ started: true as const, locale: language })),
    finish: vi.fn(async () => ''),
    cancel: vi.fn(),
    readPreference: vi.fn(async () => 'automatic' as const),
    readLanguage: vi.fn(async () => language),
    onText: vi.fn(),
    onError: vi.fn()
  }
}

it('asks the phone recognizer for the chosen language, not the page locale', async () => {
  const engine = fakeEngine('ca')
  const server = createNativeSpeechServer(engine)

  await server.serve({ action: 'status', locale: 'es-ES' })
  const started = await server.serve({ action: 'start', locale: 'es-ES' })

  expect(engine.availability).toHaveBeenCalledWith('ca')
  expect(engine.start).toHaveBeenCalledWith('ca')
  expect(started).toMatchObject({ started: true, locale: 'ca' })
})

it('keeps the phone region when the chosen language is the phone language', () => {
  expect(speechLocaleFor('es', 'es-MX')).toBe('es-MX')
  expect(speechLocaleFor('ca', 'es-ES')).toBe('ca')
  expect(speechLocaleFor('phone', undefined)).toBe('en-US')
})

it('does not start the recognizer when the session is cancelled while the language is read', async () => {
  let release: (language: string) => void = () => {}
  const engine: NativeSpeechEngine = {
    ...fakeEngine('ca'),
    readLanguage: () => new Promise<string>((resolve) => (release = resolve))
  }
  const server = createNativeSpeechServer(engine)

  const started = server.serve({ action: 'start', locale: 'es-ES' })
  await server.serve({ action: 'cancel' })
  release('ca')

  expect(await started).toMatchObject({ started: false })
  expect(engine.start).not.toHaveBeenCalled()
})

it('does not finish the recognizer for a claim that has not armed yet', async () => {
  let release: (language: string) => void = () => {}
  const engine: NativeSpeechEngine = {
    ...fakeEngine('ca'),
    readLanguage: () => new Promise<string>((resolve) => (release = resolve))
  }
  const server = createNativeSpeechServer(engine)

  const started = server.serve({ action: 'start', locale: 'es-ES' })
  const finished = await server.serve({ action: 'finish' })
  release('ca')
  await started

  expect(finished).toEqual({ text: null, failure: 'failed' })
  expect(engine.finish).not.toHaveBeenCalled()
})
