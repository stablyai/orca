// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { getDefaultSettings, getDefaultVoiceSettings } from '#shared/orca-profiles/constants'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import {
  registerDictationComposerTarget,
  retireDictationAnswer
} from '@/store/slices/dictation/dictation-composer-registry'
import { NativeChatQuestionCard } from '../native-chat/prompts/NativeChatQuestionCard'
import { DictationController } from './DictationController'
import { dispatchDictationControl } from './dictation-control-events'

afterEach(cleanup)

function defineForTest(target: object, key: string, value: unknown): void {
  const before = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { value, configurable: true })
  onTestFinished(() => {
    if (before) {
      Object.defineProperty(target, key, before)
    } else {
      Reflect.deleteProperty(target, key)
    }
  })
}

/** Voice on with `sttModel`, whose check settles with `modelStates`; `shortcut` presses the dictation chord. */
function renderWithVoice(
  sttModel: string,
  modelStates: Promise<unknown>,
  ...children: ReactNode[]
) {
  const listen = (): (() => void) => () => {}
  let shortcut = (): void => {}
  defineForTest(window, 'api', {
    ui: {
      onDictationKeyDown: (press: () => void) => {
        shortcut = press
        return () => {}
      }
    },
    speech: {
      getCatalog: async () => [],
      getModelStates: () => modelStates,
      cancelDictation: async () => {},
      onPartialTranscript: listen,
      onFinalTranscript: listen,
      onSpeechPending: listen,
      onStopped: listen,
      onError: listen
    }
  })
  const before = useAppStore.getState()
  onTestFinished(() => useAppStore.setState(before, true))
  const voice = { ...getDefaultVoiceSettings(), enabled: true, sttModel }
  useAppStore.setState({ settings: { ...getDefaultSettings('/home/test'), voice } })
  render(createElement(TooltipProvider, null, ...children))
  return { shortcut: () => shortcut() }
}

it('never opens the microphone for a question left during the speech model check', async () => {
  const model = Promise.withResolvers<{ id: string; status: string }[]>()
  const getUserMedia = vi.fn(async () => {
    throw new Error('denied')
  })
  defineForTest(navigator, 'mediaDevices', { getUserMedia })
  const card = document.body.appendChild(document.createElement('div'))
  card.tabIndex = -1
  const unregister = registerDictationComposerTarget(
    card,
    () => true,
    undefined,
    () => {}
  )
  onTestFinished(() => {
    unregister()
    card.remove()
  })
  renderWithVoice('model', model.promise, createElement(DictationController))

  card.focus()
  act(() => dispatchDictationControl('start'))
  retireDictationAnswer(card)
  await act(async () => model.resolve([{ id: 'model', status: 'ready' }]))
  expect(getUserMedia).not.toHaveBeenCalled()

  await act(async () => dispatchDictationControl('start'))
  expect(getUserMedia).toHaveBeenCalledTimes(1)
})

// The mic runs without a controller, as it does until voice setup mounts one.
it.each(['mic', 'shortcut'])('sends no pick by itself once the %s starts dictation', (start) => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const sent: number[][] = []
  const options = [{ label: 'Docs folder' }, { label: 'Pull request' }]
  const card = createElement(NativeChatQuestionCard, {
    prompt: { questions: [{ question: 'Where?', header: 'Where', multiSelect: false, options }] },
    onAnswer: (answers) => sent.push(...answers.map(({ indices }) => indices)),
    onCancel: () => {}
  })
  const { shortcut } = renderWithVoice(
    'unchecked',
    new Promise(() => {}),
    card,
    start === 'shortcut' && createElement(DictationController)
  )
  const pick = (name: RegExp): void => void fireEvent.click(screen.getByRole('button', { name }))

  pick(/Docs folder/)
  act(() => vi.advanceTimersByTime(1000))
  expect(sent).toEqual([[0]])

  pick(/Pull request/)
  if (start === 'mic') {
    pick(/Start voice input/)
  } else {
    screen.getByRole('group').focus()
    act(shortcut)
  }
  act(() => vi.advanceTimersByTime(1000))
  expect(sent).toEqual([[0]])

  pick(/^Submit$/)
  expect(sent).toEqual([[0], [1]])
})
