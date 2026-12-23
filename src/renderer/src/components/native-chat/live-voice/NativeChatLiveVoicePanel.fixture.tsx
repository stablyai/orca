import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { VoiceCallState } from '@/runtime/native-chat/live-voice/native-chat-live-voice-session'
import type {
  LiveVoiceTranscript,
  VoiceTaskStatus
} from '../../../../../shared/agent-session/live-voice'
import { NativeChatLiveVoicePanel } from './NativeChatLiveVoicePanel'
import { NativeChatVoiceTranscriptLine } from './NativeChatVoiceTranscriptLine'

const TASK_ID = '5a3f6a53-6f0a-4d7e-9a37-2f0f5b1f7c11'
const SAID: LiveVoiceTranscript[] = [
  { role: 'user', text: 'Do the sample tests pass?' },
  { role: 'assistant', text: 'All twelve pass. The slowest takes two seconds.' }
]
const nothing = (): void => {}

function panel(
  state: VoiceCallState,
  transcripts: LiveVoiceTranscript[] = [],
  task?: VoiceTaskStatus,
  openChat?: () => void
): React.JSX.Element {
  return (
    <div className="rounded-md border border-floating-border bg-floating-surface">
      <NativeChatLiveVoicePanel
        titleId="voice-title"
        state={state}
        transcripts={transcripts}
        task={task}
        canDraft
        start={nothing}
        stop={nothing}
        cancelTask={nothing}
        addToDraft={nothing}
        openChat={openChat}
      />
    </div>
  )
}

export const idle = defineFixture({ width: 320, render: () => panel({ phase: 'idle' }) })
export const live = defineFixture({
  width: 320,
  render: () => panel({ phase: 'live' }, SAID, { id: TASK_ID, phase: 'working' })
})
export const needsAnswer = defineFixture({
  width: 320,
  render: () =>
    panel({ phase: 'live' }, SAID.slice(0, 1), { id: TASK_ID, phase: 'attention' }, nothing)
})
export const failed = defineFixture({
  width: 320,
  render: () => panel({ phase: 'failed', issue: { kind: 'connection' } })
})
export const transcript = defineFixture({
  width: 480,
  render: () => (
    <div className="space-y-3 p-4">
      <NativeChatVoiceTranscriptLine speaker="user" text={SAID[0].text} />
      <NativeChatVoiceTranscriptLine speaker="assistant" text={SAID[1].text} />
    </div>
  )
})
