import { useSyncExternalStore } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatDock } from '../../pane/dock/NativeChatDock'
import { NativeChatComposer } from '../NativeChatComposer'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { TerminalQuickCommand } from '../../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { teammateViewOwner } from '../../../../../../shared/workspace/identity/teammate-view-owner-name'
import { personWorkspaceKey } from '../../../../../../shared/workspace/identity/person-workspace-key'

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

// A teammate's view runs on an environment no host catalog names, so its raw id is the host label.
const TEAMMATE_VIEW = personWorkspaceKey({
  folderWorkspaceId: 'ws4f9c2a7e5b1d4c8fa2e6b0d9c4f1a7e3',
  botId: 'bot7d2e9a4c1f6b8e3a',
  accountId: 'acct5e8b3d1a9c7f2b6d'
})
const TEAMMATE_PROMPTS: TerminalQuickCommand[] = [
  {
    id: 'teammate-deploy',
    label: 'Revisar o deploy de hoje',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Revise o deploy de hoje e aponte o que pode falhar.'
  }
]

const TEAMMATE_HOST_READS = {
  ready: { commands: TEAMMATE_PROMPTS, error: null, ready: true, supported: true },
  failed: { commands: [], error: 'Connection refused', ready: false, supported: null }
}

function composerWith(
  draft: string,
  interact?: (frame: HTMLElement) => Promise<void>,
  teammateView?: { width: number; read?: 'pending' | 'failed'; remoteOnly?: true }
) {
  const read = teammateView?.read
  const scope = `prompts-fixture:${draft}:${interact?.name ?? 'open'}:${teammateView?.width ?? ''}:${read ?? ''}:${teammateView?.remoteOnly ? 'remote-only' : ''}`
  const structuredTransport = teammateView ? { ...transport, worktreeId: TEAMMATE_VIEW } : transport
  return defineFixture({
    width: teammateView?.width ?? 560,
    setup: () => {
      sent = 0
      useAppStore.setState((state) => ({
        settings: state.settings && {
          ...state.settings,
          terminalQuickCommands: teammateView?.remoteOnly ? [] : QUICK_COMMANDS
        },
        ...(teammateView
          ? {
              loadRuntimeTerminalQuickCommands: async () => {},
              runtimeTerminalQuickCommands: new Map(
                read === 'pending'
                  ? []
                  : [
                      [
                        teammateViewOwner(TEAMMATE_VIEW),
                        {
                          ...TEAMMATE_HOST_READS[read ?? 'ready'],
                          connectionGeneration: 0,
                          loading: false
                        }
                      ]
                    ]
              )
            }
          : {})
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
            structuredTransport={structuredTransport}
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

/** `/revisar` in a teammate's view: prompts from this computer and the view's host, whose label is a
 *  long unbroken id, at 320px, 390px and 720px. */
export const hostLabel320 = composerWith('/revisar', undefined, { width: 320 })
export const hostLabel390 = composerWith('/revisar', undefined, { width: 390 })
export const hostLabel720 = composerWith('/revisar', undefined, { width: 720 })

/** `/deploy` matches only the view host's prompt, while that host's first read is pending or
 *  after it failed. */
export const remotePending390 = composerWith('/deploy', undefined, { width: 390, read: 'pending' })
export const remoteFailed390 = composerWith('/deploy', undefined, { width: 390, read: 'failed' })
export const remoteReady390 = composerWith('/deploy', undefined, { width: 390 })

/** The same reads with no prompt saved on this computer: every prompt lives on the view's host. */
export const remoteOnlyPending390 = composerWith('/deploy', undefined, {
  width: 390,
  read: 'pending',
  remoteOnly: true
})
export const remoteOnlyFailed390 = composerWith('/deploy', undefined, {
  width: 390,
  read: 'failed',
  remoteOnly: true
})
export const remoteOnlyReady390 = composerWith('/deploy', undefined, {
  width: 390,
  remoteOnly: true
})
