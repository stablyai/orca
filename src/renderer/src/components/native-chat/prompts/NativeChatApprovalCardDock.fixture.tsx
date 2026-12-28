import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { NativeChatDock, NativeChatDockTranscript } from '../pane/dock/NativeChatDock'
import {
  NativeChatSubagentSheetLayer,
  NativeChatSubagentSheetPromptSlot
} from '../subagents/NativeChatSubagentSheetLayer'
import { NativeChatStructuredPromptCard } from './NativeChatStructuredPromptCard'

const PROMPT: StructuredPromptItem = {
  itemId: 'approval-1',
  revision: 0,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'approval',
    title: 'Allow Bash?',
    toolName: 'Bash',
    description: 'Check timeouts first, then recheck types and messages',
    decisionReason: 'Dangerous rm operation on possibly-empty variable path: "$S"',
    detail: '{"command":"S=$(dirname file)\\ncd $S\\nls\\nrm -rf \\"$S\\"","timeout":90000}',
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'allowForSession', label: 'Allow for this session' },
      { id: 'deny', label: 'Deny', intent: 'reject_once' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedAt: null, resolvedBy: null }
  }
}

// The app's own nesting, whose boxless wrappers the dock fit has to see through.
function Pane({ height }: { height: number }) {
  const input = useRef<HTMLTextAreaElement>(null)
  return (
    <div
      data-native-chat-root="true"
      className="native-chat-appearance relative flex flex-col overflow-hidden bg-chat-pane [container-type:size]"
      style={{ ...nativeChatAppearanceStyle({}), height }}
    >
      <NativeChatSubagentSheetLayer paneKey="fixture:approval-dock" sessionKey="fixture">
        <NativeChatDockTranscript>
          <p className="p-4 text-sm text-chat-foreground">Reading the spec first.</p>
        </NativeChatDockTranscript>
        <NativeChatDock>
          <NativeChatSubagentSheetPromptSlot agentId={undefined}>
            <NativeChatStructuredPromptCard
              prompt={PROMPT}
              promptResponse={{ holds: () => false, respond: async () => null }}
              declineReply={{ agentLabel: 'Claude', sessionId: 'fixture', send: async () => true }}
              onCancel={() => {}}
              shouldFocus={false}
              answerInputRef={input}
            />
          </NativeChatSubagentSheetPromptSlot>
        </NativeChatDock>
      </NativeChatSubagentSheetLayer>
    </div>
  )
}

const pane = (height: number, width = 760) =>
  defineFixture({
    width,
    render: () => <Pane height={height} />
  })

export const tall = pane(640)
export const short = pane(300)
export const shorter = pane(200)
export const narrow = pane(420, 360)
