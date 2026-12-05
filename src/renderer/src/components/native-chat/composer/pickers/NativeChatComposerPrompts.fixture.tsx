import { useSyncExternalStore } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatDock } from '../../pane/dock/NativeChatDock'
import { NativeChatComposer } from '../NativeChatComposer'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { TerminalQuickCommand } from '../../../../../../shared/terminal/quick-commands/terminal-quick-command-types'

// The real composer over saved Quick Commands; the count below says whether a pick sent.
const QUICK_COMMANDS: TerminalQuickCommand[] = [
  {
    id: 'review',
    label: 'Revisar mudanças',
    action: 'agent-prompt',
    agent: 'claude',
    prompt:
      'Revise as mudanças deste branch contra a main.\nAponte riscos, testes faltando e nomes confusos.'
  },
  {
    id: 'explain',
    label: 'Explicar erro',
    action: 'agent-prompt',
    agent: 'codex',
    prompt: 'Explique o erro abaixo, a causa provável e a menor correção.'
  },
  {
    id: 'pre-review',
    label: 'Pré-revisar PR',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Leia o diff como um revisor faria antes de abrir o PR.'
  },
  { id: 'status', label: 'Revisar status', command: 'git status', appendEnter: true },
  {
    id: 'other-repo',
    label: 'Revisar outro repo',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Only in another repo.',
    scope: { type: 'repo', repoId: 'another-repo' }
  }
]

let sent = 0
const listeners = new Set<() => void>()
const countSend = (): false => {
  sent += 1
  listeners.forEach((listener) => listener())
  return false
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const transport: NativeChatStructuredComposerTransport = {
  capturePresentation: () => () => true,
  send: countSend,
  dispatchCommand: async () => {
    countSend()
    return { handled: true, accepted: true, error: null }
  },
  optionsSurface: {
    getSnapshot: () => [],
    setOption: async () => ({ snapshot: [] }),
    invokeAction: async () => ({ snapshot: [] }),
    subscribe: () => () => {}
  },
  optionSnapshot: [],
  sessionCommands: [
    { name: 'review', kind: 'command', description: 'Review the current changes' },
    { name: 'compact', kind: 'command', description: 'Compact the conversation' },
    { name: 'release-notes', kind: 'skill', description: 'Draft release notes from merged PRs' }
  ],
  onError: () => {},
  runtime: 'local',
  sessionId: 'prompts-fixture-session',
  runtimeEnvironmentId: null
}

function SentCount() {
  const count = useSyncExternalStore(subscribe, () => sent)
  return <div className="px-3 pb-2 text-xs text-muted-foreground">Messages sent: {count}</div>
}

async function scrollToPrompts(): Promise<void> {
  const listbox = document.querySelector<HTMLElement>('[role="listbox"]')
  const heading = [...(listbox?.children ?? [])].find((node) => node.textContent === 'Prompts')
  if (!listbox || !(heading instanceof HTMLElement)) {
    throw new Error('Prompts group not found')
  }
  listbox.scrollTop = heading.offsetTop - 96
  await new Promise((resolve) => setTimeout(resolve, 50))
}

function composerWith(draft: string, interact?: (frame: HTMLElement) => Promise<void>) {
  const scope = `prompts-fixture:${draft}:${interact?.name ?? 'open'}`
  return defineFixture({
    width: 560,
    setup: () => {
      sent = 0
      useAppStore.setState((state) => ({
        settings: state.settings && { ...state.settings, terminalQuickCommands: QUICK_COMMANDS }
      }))
      updateNativeChatComposerDraft(scope, { text: draft, images: [] }, 'immediate')
    },
    interact,
    render: () => (
      <div
        data-native-chat-root="true"
        className="native-chat-appearance flex flex-col bg-chat-pane"
        style={{ ...nativeChatAppearanceStyle({}), height: 460 }}
      >
        <div className="flex-1" />
        <NativeChatDock>
          <NativeChatComposer
            terminalTabId="prompts-fixture-tab"
            paneKey={scope}
            targetPtyId={null}
            agent="claude"
            structuredTransport={transport}
          />
        </NativeChatDock>
        <SentCount />
      </div>
    )
  })
}

/** `/` at the start: the agent's commands, then Prompts, then skills. */
export const slashMenu = composerWith('/', scrollToPrompts)

/** `/revisar` after text: "Revisar mudanças" by prefix, then "Pré-revisar PR" by substring. */
export const midDraftFiltered = composerWith('Antes de abrir o PR: /revisar')
