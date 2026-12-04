import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import { NativeChatComposerActions } from '../composer/controls/NativeChatComposerActions'
import { NativeChatVoiceCallBar } from './NativeChatVoiceCallBar'
import type { BotVoiceCall, BotVoiceCallPhase } from './use-bot-voice-call'

const noop = (): void => {}

function call(phase: BotVoiceCallPhase, muted = false): BotVoiceCall {
  return {
    phase,
    muted,
    unavailable: false,
    start: noop,
    end: noop,
    toggleMute: noop,
    skipSpeaking: noop
  }
}

// The bar above a bot chat's composer, whose actions row shows the call button only while no call is on.
const DICTATION_READY: Partial<VoiceSettings> = { enabled: true, sttModel: 'parakeet-tdt-0.6b-v3' }

function scene(
  width: number,
  voiceCall: BotVoiceCall,
  voice: Partial<VoiceSettings> = DICTATION_READY,
  dictationDisabled = false,
  /** Room above the composer for a tooltip the shot opens. */
  top = 0
) {
  return defineFixture({
    store: {
      settings: {
        ...getDefaultSettings('/home/fixture'),
        voice: { ...getDefaultVoiceSettings(), ...voice }
      }
    },
    render: () => (
      <div style={{ width, paddingTop: top }} className="native-chat-appearance">
        <NativeChatVoiceCallBar call={voiceCall} />
        <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5">
          <div className="px-2 pb-6 pt-1 text-sm text-muted-foreground">Ask anything</div>
          <NativeChatComposerActions
            attachDisabled={false}
            dictationDisabled={dictationDisabled}
            voiceCall={voiceCall}
            sendDisabled
            isWorking={voiceCall.phase === 'waiting'}
            isDictating={voiceCall.phase === 'listening' && !voiceCall.muted}
            isDictationHoldMode={false}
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
  })
}

export const idle390 = scene(390, call('off'))
export const listening390 = scene(390, call('listening'))
export const thinking390 = scene(390, call('waiting'))
export const speaking390 = scene(390, call('speaking'))
export const muted390 = scene(390, call('listening', true))
export const speaking320 = scene(320, call('speaking'))
export const speaking720 = scene(720, call('speaking'))
// Setup missing: the call button stays clickable (it opens Settings > Voice) and its tooltip says why.
export const dictationOff390 = {
  ...scene(390, call('off'), { enabled: false }, true, 56),
  // A mouse resting on the button opens its tooltip.
  interact: async (frame: HTMLElement) => {
    frame
      .querySelector('button[aria-label^="Voice calls need"]')
      ?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 1200))
    if (!document.querySelector('[role="tooltip"]')?.textContent?.includes('Settings > Voice')) {
      throw new Error('The call button must say why it is unavailable')
    }
  }
}
export const noModel390 = scene(390, call('off'), { enabled: true, sttModel: '' })
export const chatNotReady390 = scene(390, call('off'), DICTATION_READY, true)
