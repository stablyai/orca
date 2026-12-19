import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatMessageList } from '../NativeChatMessageList'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../appearance/native-chat-appearance-style'

const REPLY = [
  'Skin tones «👋» → «👋🏽», a selector «❤» → «❤️», a joiner 👩‍💻, a flag 🇺🇦, a keycap 1️⃣ 🎉',
  '',
  '- A list item ✅ with 🚀',
  '',
  '| Status | Emoji |',
  '| --- | --- |',
  '| Done | ✅ 👍🏻 |',
  '',
  'Inline `code 🐛 ✨` stays in its pill.',
  '',
  '```',
  'const status = "🚀 shipped"',
  '```'
].join('\n')

function message(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return {
    id,
    role,
    timestamp: 1_800_000_000_000 + (role === 'user' ? 0 : 60_000),
    source: 'transcript',
    blocks: [{ type: 'text', text }]
  }
}

function EmojiReply({ settings }: { settings: Partial<GlobalSettings> }): React.JSX.Element {
  const session: NativeChatLiveSession = {
    agent: 'claude',
    sessionId: 'emoji',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied',
    messages: [
      message('ask', 'user', 'Which emoji made it? 🤔'),
      message('reply', 'assistant', REPLY)
    ]
  }
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  return (
    <div
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex h-[460px] flex-col`}
      style={nativeChatAppearanceStyle({ theme, ...settings })}
    >
      <NativeChatMessageList session={session} isWorking={false} expandSignal={false} />
    </div>
  )
}

export const systemFont = defineFixture({ width: 600, render: () => <EmojiReply settings={{}} /> })

export const terminalFont = defineFixture({
  width: 600,
  render: () => (
    <EmojiReply
      settings={{
        terminalFontFamily: 'SF Mono',
        nativeChatAppearance: { fontSize: 14, matchTerminalInterface: true }
      }}
    />
  )
})

// A font setting that names the system emoji font puts it ahead of the fallback family.
export const listedEmojiFont = defineFixture({
  width: 600,
  render: () => (
    <EmojiReply
      settings={{
        terminalFontFamily: 'Menlo, Apple Color Emoji',
        nativeChatAppearance: { fontSize: 14, matchTerminalInterface: true }
      }}
    />
  )
})
