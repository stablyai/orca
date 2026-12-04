import { defineFixture } from '../../../component-fixtures/component-fixture'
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
function scene(width: number, voiceCall: BotVoiceCall) {
  return defineFixture({
    render: () => (
      <div style={{ width }} className="native-chat-appearance">
        <NativeChatVoiceCallBar call={voiceCall} />
        <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5">
          <div className="px-2 pb-6 pt-1 text-sm text-muted-foreground">Ask anything</div>
          <NativeChatComposerActions
            attachDisabled={false}
            dictationDisabled={false}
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
