import { useRef, type ReactNode } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { nativeChatInvocations } from '#shared/native-chat/input/commands/native-chat-skill-visibility'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from './appearance/native-chat-appearance-style'
import { NativeChatUserMessageRow } from './messages/rows/NativeChatUserMessageRow'
import { NativeChatInvocationsContext } from './native-chat-markdown-mentions'

const SKILLS = [
  { name: 'submit-pr', kind: 'skill' as const },
  { name: 'work-pets:create-pet', kind: 'skill' as const }
]

function SentRow({ text, id }: { text: string; id: string }): ReactNode {
  const rowRef = useRef<HTMLDivElement>(null)
  const message: NativeChatMessage = {
    id,
    role: 'user',
    blocks: [{ type: 'text', text }],
    timestamp: 1_800_000_000_000,
    source: 'transcript'
  }
  const { markdown, prose } = deriveNativeChatRowContent(message.blocks)
  return (
    <NativeChatUserMessageRow
      message={message}
      markdown={markdown}
      prose={prose}
      rowRef={rowRef}
      onRefolded={() => undefined}
    />
  )
}

function sent(agent: AgentType, texts: readonly string[]) {
  const invocations = nativeChatInvocations(agent, SKILLS)
  return defineFixture({
    width: 640,
    render: () => (
      <NativeChatInvocationsContext value={invocations}>
        <div
          className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} @container flex flex-col gap-1 bg-chat-canvas p-4`}
          style={nativeChatAppearanceStyle({})}
        >
          {texts.map((text, index) => (
            <SentRow key={text} id={`user-${index}`} text={text} />
          ))}
        </div>
      </NativeChatInvocationsContext>
    )
  })
}

export const slash = sent('claude', [
  '/submit-pr',
  '/compact keep the API decisions',
  'Fix the typo, then /submit-pr, and run /work-pets:create-pet.',
  '改完错别字再/submit-pr，然后用/work-pets:create-pet做一个。',
  '/usr/local/bin is missing, so is src/submit-pr and `/submit-pr`',
  'Use /compact later, see /tmp and $PATH'
])

export const dollar = sent('codex', [
  '$submit-pr',
  '/goal ship the release',
  'Fix the typo, then $submit-pr',
  '$PATH is wrong and costs $100'
])
