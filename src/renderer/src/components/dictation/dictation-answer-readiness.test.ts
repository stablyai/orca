// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings, getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import {
  registerDictationComposerTarget,
  retireDictationAnswer
} from '@/store/slices/dictation/dictation-composer-registry'
import { DictationController } from './DictationController'
import { dispatchDictationControl } from './dictation-control-events'

afterEach(cleanup)

it('never opens the microphone for a question left during the speech model check', async () => {
  const model = Promise.withResolvers<{ id: string; status: string }[]>()
  const getUserMedia = vi.fn(async () => {
    throw new Error('denied')
  })
  const listen = (): (() => void) => () => {}
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true })
  Object.assign(window, {
    api: {
      ui: { onDictationKeyDown: listen },
      speech: {
        getCatalog: async () => [],
        getModelStates: () => model.promise,
        cancelDictation: async () => {},
        onPartialTranscript: listen,
        onFinalTranscript: listen,
        onSpeechPending: listen,
        onStopped: listen,
        onError: listen
      }
    }
  })
  const voice = { ...getDefaultVoiceSettings(), enabled: true, sttModel: 'model' }
  useAppStore.setState({ settings: { ...getDefaultSettings('/home/test'), voice } })
  const card = document.body.appendChild(document.createElement('div'))
  card.tabIndex = -1
  registerDictationComposerTarget(
    card,
    () => true,
    undefined,
    () => {}
  )
  render(createElement(TooltipProvider, null, createElement(DictationController)))

  card.focus()
  act(() => dispatchDictationControl('start'))
  retireDictationAnswer(card)
  await act(async () => model.resolve([{ id: 'model', status: 'ready' }]))
  expect(getUserMedia).not.toHaveBeenCalled()

  await act(async () => dispatchDictationControl('start'))
  expect(getUserMedia).toHaveBeenCalledTimes(1)
})
