import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  publishInlineDictationSession,
  resetInlineDictationStore,
  type DictationInlineSession
} from '../../../dictation/dictation-inline-store'
import {
  publishDictationMeter,
  resetDictationMeter
} from '../../../dictation/dictation-meter-store'
import { NativeChatComposerField } from '../editor/NativeChatComposerField'

const SCOPE = 'fixture:inline-dictation'
const noop = () => {}
const ime = { isComposing: () => false, ownsKeyDown: () => false, reset: noop, setComposing: noop }

function InlineDictationComposer({ isWorking = false }: { isWorking?: boolean }) {
  return (
    <div className="native-chat-appearance bg-chat-pane">
      <div data-native-chat-composer-scope={SCOPE}>
        <NativeChatComposerField
          draftScopeKey={SCOPE}
          textareaRef={{ current: null }}
          draft=""
          disabled={false}
          hasPty
          canSend
          autocomplete={{ mode: 'none' }}
          mentionFiles={{ files: [], loading: false, failed: false }}
          activeSuggestion={0}
          notices={[]}
          imageAttachments={[]}
          sendButtonDisabled={false}
          isWorking={isWorking}
          hasDraft={false}
          attachDisabled={false}
          dictationDisabled={false}
          isDictating
          isDictationHoldMode={false}
          imeEnterGesture={ime}
          onDraftChange={noop}
          onTextareaSelect={noop}
          onKeyDown={noop}
          onImeSettled={noop}
          onPaste={noop}
          pickerListboxId="fixture-inline-dictation-picker"
          onChoosePickerItem={noop}
          onRetrySkills={noop}
          onChooseMentionFile={noop}
          onRemoveImageAttachment={noop}
          onAttach={noop}
          onDictationToggle={noop}
          onDictationHoldStart={noop}
          onDictationHoldEnd={noop}
          onSend={noop}
          sessionOptionsSurface={null}
          sessionOptionsSnapshot={[]}
        />
      </div>
    </div>
  )
}

function setupSession(overrides: Partial<DictationInlineSession> = {}, meterLevel = 0.55) {
  resetInlineDictationStore()
  publishInlineDictationSession({
    scopeKey: SCOPE,
    captureLive: true,
    recordingStartedAt: null,
    recordingStoppedAt: null,
    failure: null,
    queued: null,
    cleaning: false,
    recordingKey: 1,
    ...overrides
  })
  if (meterLevel > 0) {
    publishDictationMeter({ level: meterLevel, isSpeaking: true, isClipping: false })
  } else {
    resetDictationMeter()
  }
}

export const listening = defineFixture({
  width: 720,
  store: { dictationState: 'listening' },
  setup: () => setupSession(),
  render: () => <InlineDictationComposer />
})

export const listeningNarrow = defineFixture({
  width: 320,
  store: { dictationState: 'listening' },
  setup: () => setupSession(),
  render: () => <InlineDictationComposer />
})

export const activeAgentDictating = defineFixture({
  width: 720,
  store: { dictationState: 'listening' },
  setup: () => setupSession(),
  render: () => <InlineDictationComposer isWorking />
})

export const liveTranscription = defineFixture({
  width: 720,
  store: {
    dictationState: 'listening',
    liveText: {
      committed: 'Write a very long detailed bedtime story about a tiny',
      tentative: 'yellow submarine',
      speechPending: false
    }
  },
  setup: () => setupSession(),
  render: () => <InlineDictationComposer />,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label="Show live transcription"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
})

export const stoppingSpinner = defineFixture({
  width: 720,
  store: { dictationState: 'stopping' },
  setup: () => setupSession({}, 0),
  render: () => <InlineDictationComposer />,
  interact: async () => {
    await new Promise((resolve) => setTimeout(resolve, 260))
  }
})

export const queuedSendSpinner = defineFixture({
  width: 720,
  store: { dictationState: 'stopping' },
  setup: () => setupSession({ queued: 'chat' }, 0),
  render: () => <InlineDictationComposer isWorking />
})

export const transcribeFailed = defineFixture({
  width: 720,
  store: { dictationState: 'error' },
  setup: () => setupSession({ failure: 'transcribe' }, 0),
  render: () => <InlineDictationComposer />
})
