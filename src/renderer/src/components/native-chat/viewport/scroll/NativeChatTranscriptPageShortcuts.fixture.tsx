import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatSurface } from '../../NativeChatSurface'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import { useNativeChatSurface } from '../../use-native-chat-surface'
import { NativeChatComposerPane } from '../../composer/NativeChatComposerPane'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'

const TAB_ID = 'fixture-chat-page'
const DRAFT = 'Review the parser before continuing.'
const messages: NativeChatMessage[] = Array.from({ length: 16 }, (_, index) => ({
  id: `page-${index + 1}`,
  role: index % 2 === 0 ? 'user' : 'assistant',
  timestamp: Date.parse('2026-12-04T15:14:00Z') + index * 60_000,
  source: 'transcript',
  blocks: [
    {
      type: 'text',
      text: `Step ${index + 1}: Review the parser, keep the input intact, and verify the output.`
    }
  ]
}))
const session: NativeChatLiveSession = {
  agent: 'claude',
  sessionId: TAB_ID,
  status: 'ready',
  readPhase: 'ready',
  hasMore: false,
  loadingEarlier: false,
  olderHistoryGeneration: 0,
  loadEarlier: async () => 'applied',
  messages
}
const transport: NativeChatStructuredComposerTransport = {
  capturePresentation: () => () => true,
  send: () => false,
  dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
  optionsSurface: {
    getSnapshot: () => [],
    setOption: async () => ({ snapshot: [] }),
    invokeAction: async () => ({ snapshot: [] }),
    subscribe: () => () => {}
  },
  optionSnapshot: [],
  onError: () => {},
  runtime: 'local',
  sessionId: TAB_ID,
  worktreeId: 'fixture',
  runtimeEnvironmentId: null
}

function PageShortcutsChat(): React.JSX.Element {
  const composerRef = useRef<NativeChatComposerHandle>(null)
  const transcriptRef = useRef<NativeChatMessageListHandle>(null)
  const surface = useNativeChatSurface({
    tabId: TAB_ID,
    sessionId: TAB_ID,
    isVisible: true,
    isFocusedGroup: true,
    composerRef,
    transcriptRef,
    fileLinkContext: null,
    composerReady: true,
    conversationShown: true
  })
  return (
    <div className="h-[500px]">
      <NativeChatSurface surface={surface} working={false}>
        <NativeChatMessageList
          ref={transcriptRef}
          session={session}
          isWorking={false}
          expandSignal={false}
        />
        <NativeChatComposerPane
          ref={composerRef}
          terminalTabId={TAB_ID}
          paneKey={TAB_ID}
          agent="claude"
          targetPtyId={null}
          structuredTransport={transport}
        />
      </NativeChatSurface>
    </div>
  )
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  )
}

async function pageUp(frame: HTMLElement): Promise<void> {
  await settle()
  const editor = frame.querySelector<HTMLElement>('[data-native-chat-prompt-editor]')
  const viewport = frame.querySelector<HTMLElement>('[data-native-chat-scroll]')
  if (!editor || !viewport) {
    throw new Error('The chat fixture did not mount')
  }
  editor.focus({ preventScroll: true })
  const selection = document.getSelection()
  const draftRange = document.createRange()
  draftRange.selectNodeContents(editor)
  selection?.removeAllRanges()
  selection?.addRange(draftRange)
  document.execCommand('insertText', false, DRAFT)
  await settle()
  const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode()
  if (!text || !selection || editor.textContent !== DRAFT) {
    throw new Error('Fixture draft did not reach the composer')
  }
  selection.collapse(text, 7)
  viewport.scrollTop = viewport.scrollHeight
  await settle()
  const start = viewport.scrollTop
  editor.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'PageUp',
      code: 'PageUp',
      altKey: true,
      bubbles: true,
      cancelable: true
    })
  )
  await settle()
  if (
    document.activeElement !== editor ||
    selection.anchorNode !== text ||
    selection.anchorOffset !== 7 ||
    editor.textContent !== DRAFT
  ) {
    throw new Error('The shortcut moved the focus, caret, or draft')
  }
  frame.dataset.startScroll = String(start)
  frame.dataset.pageUpScroll = String(viewport.scrollTop)
}

export const composerPageUp = defineFixture({
  width: 660,
  render: () => <PageShortcutsChat />,
  interact: pageUp
})
