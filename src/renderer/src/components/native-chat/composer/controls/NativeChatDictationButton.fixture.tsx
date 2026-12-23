import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../../../shared/orca-profiles/constants'
import type { UiLanguage } from '../../../../../../shared/i18n/ui-language'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'
import type { SpeechModelState, VoiceSettings } from '../../../../../../shared/speech/speech-types'
import { setRendererUiLanguage } from '@/i18n/i18n'
import {
  nativeChatDictationFieldProps,
  useNativeChatDictation
} from '../editor/use-native-chat-dictation'
import { NativeChatComposerActions } from './NativeChatComposerActions'

const noop = (): void => {}
const paint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

const snapshot: SessionOptionDescriptor[] = [
  {
    id: 'model',
    label: 'Model',
    category: 'model',
    transport: 'agent-session',
    valueSource: 'applied',
    settable: true,
    kind: {
      type: 'select',
      currentValue: 'opus',
      choices: [{ value: 'opus', label: 'Opus 5.5' }]
    }
  }
]

const surface: SessionOptionsSurface = {
  getSnapshot: () => snapshot,
  subscribe: () => noop,
  setOption: async () => ({ snapshot }),
  invokeAction: async () => ({ snapshot })
}

function ComposerDictationPreview({
  composerDisabled = false
}: {
  composerDisabled?: boolean
}): React.JSX.Element {
  const textareaRef = useRef<{ focus: () => void } | null>(null)
  const dictation = useNativeChatDictation(textareaRef, composerDisabled)
  return (
    <div className="pt-16 pb-2">
      <div
        data-composer-field
        className="native-chat-appearance rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5"
      >
        <NativeChatComposerActions
          attachDisabled={composerDisabled}
          {...nativeChatDictationFieldProps(dictation)}
          sendDisabled={composerDisabled}
          isWorking={false}
          onAttach={noop}
          onSend={noop}
          sessionOptionsSurface={surface}
          sessionOptionsSnapshot={snapshot}
          agent="claude"
        />
      </div>
    </div>
  )
}

function dictationFixture({
  voice,
  modelStates = [],
  composerDisabled = false,
  language = 'en',
  width = 520,
  expectedTooltip,
  expectTooltip = true
}: {
  voice?: Partial<VoiceSettings>
  modelStates?: SpeechModelState[]
  composerDisabled?: boolean
  language?: UiLanguage
  width?: number
  expectedTooltip?: string
  expectTooltip?: boolean
}) {
  return defineFixture({
    width,
    store: {
      modelStates,
      settings: {
        ...getDefaultSettings('/home/fixture'),
        uiLanguage: language,
        voice: {
          ...getDefaultVoiceSettings(),
          ...voice
        }
      }
    },
    render: () => <ComposerDictationPreview composerDisabled={composerDisabled} />,
    interact: async (frame) => {
      await setRendererUiLanguage(language)
      await paint()
      const control = frame.querySelector<HTMLElement>('[data-composer-control="dictation"]')
      const button = control?.querySelector<HTMLButtonElement>('button')
      if (!button) {
        throw new Error('The dictation control must render a button')
      }
      if (!expectTooltip) {
        button.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
        )
        await new Promise((resolve) => setTimeout(resolve, 700))
        if (document.querySelector('[data-slot="tooltip-content"]')) {
          throw new Error('A disabled composer must not show a voice-setup tooltip')
        }
        return
      }
      const trigger = control?.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]')
      if (!trigger) {
        throw new Error('The dictation button must mount a tooltip trigger')
      }
      trigger.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
      )
      let content: HTMLElement | null = null
      for (let attempt = 0; attempt < 60 && !content; attempt += 1) {
        await paint()
        content = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]')
      }
      if (!content) {
        throw new Error('Hovering the dictation button must open its tooltip')
      }
      await Promise.allSettled(content.getAnimations().map((animation) => animation.finished))
      const box = content.getBoundingClientRect()
      if (
        box.left < 0 ||
        box.top < 0 ||
        box.right > window.innerWidth ||
        box.bottom > window.innerHeight
      ) {
        throw new Error('The dictation tooltip must stay inside the viewport')
      }
      if (expectedTooltip && !content.innerText.includes(expectedTooltip)) {
        throw new Error(
          `Expected dictation tooltip to contain "${expectedTooltip}", got "${content.innerText}"`
        )
      }
    }
  })
}

export const noModelHover = dictationFixture({
  voice: { enabled: false, sttModel: '' },
  expectedTooltip: 'No speech model downloaded. Download one in Settings → Voice → Speech model.'
})

export const zhNoModelHover = dictationFixture({
  voice: { enabled: false, sttModel: '' },
  language: 'zh',
  expectedTooltip: '尚未下载语音模型，可前往“设置 → 语音 → 语音模型”下载后使用'
})

export const voiceOffHover = dictationFixture({
  voice: { enabled: false, sttModel: 'parakeet-v3' },
  expectedTooltip: 'Voice dictation is off. Turn it on in Settings → Voice.'
})

export const enabledHover = dictationFixture({
  voice: { enabled: true, sttModel: 'parakeet-v3' },
  expectedTooltip: 'Start dictation'
})

export const composerDisabledHover = dictationFixture({
  voice: { enabled: false, sttModel: '' },
  composerDisabled: true,
  expectTooltip: false
})

export const noModelNarrowHover = dictationFixture({
  voice: { enabled: false, sttModel: '' },
  width: 320,
  expectedTooltip: 'No speech model downloaded. Download one in Settings → Voice → Speech model.'
})
