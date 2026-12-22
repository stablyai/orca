import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatDock } from '../../pane/dock/NativeChatDock'
import { NativeChatComposer } from '../../composer/NativeChatComposer'
import { NativeChatQueuedMessageList } from '../NativeChatQueuedMessageList'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import type { StructuredAgentSessionQueuedMessagesController } from '../use-structured-agent-session-queued-messages'
import type { QueuedMessageCard } from '../../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

const SCOPE = 'queued-edit-fixture'

const MESSAGES: Pick<QueuedMessageCard, 'text' | 'from'>[] = [
  {
    text: 'Draft 3 is published with the interactive mock; the share link has the new states.',
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'Docs helper', terminalHandle: null, orcaSessionId: null },
          name: 'Docs helper'
        }
      ],
      orchestration: null
    }
  },
  { text: 'Can we ship the Slack card this week?' },
  { text: 'When that is done, rebase on main and push.' }
]

const CARDS: QueuedMessageCard[] = MESSAGES.map((message, i) => ({
  ...message,
  messageId: `m${i}`,
  position: i,
  state: 'waiting',
  hold: 'turn'
}))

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
  sessionId: 'queued-edit-fixture-session',
  runtimeEnvironmentId: null
}

function controller(edited: QueuedMessageCard): StructuredAgentSessionQueuedMessagesController {
  const noop = async (): Promise<void> => {}
  return {
    cards: CARDS,
    queueCapable: true,
    holds: () => false,
    pausedIds: new Set<string>(),
    agentMail: [],
    agentMailEditable: () => false,
    mailLeads: false,
    stopping: false,
    clearCapable: true,
    pause: null,
    resume: async () => true,
    clear: async () => true,
    queuePending: null,
    pending: () => null,
    steer: noop,
    remove: noop,
    editCapable: true,
    editor: {
      messageId: edited.messageId,
      draftScopeKey: SCOPE,
      text: edited.text,
      change: () => {},
      acquiring: false,
      saving: false,
      canSave: true,
      imagesCapable: true,
      save: () => {},
      cancel: () => {}
    },
    edit: noop,
    steerHead: undefined,
    isWorking: true
  }
}

// One queued card open in its inline editor, above the chat's own composer.
function editing(index: number, width: number) {
  const edited = CARDS[index]
  return defineFixture({
    width,
    // Each theme's shot starts from the card's own text.
    setup: () =>
      updateNativeChatComposerDraft(SCOPE, { text: edited.text, images: [] }, 'immediate'),
    render: () => (
      <div
        data-native-chat-root="true"
        className="native-chat-appearance flex flex-col bg-chat-pane"
        style={{ ...nativeChatAppearanceStyle({}), height: 520 }}
      >
        <div className="flex-1" />
        <NativeChatDock>
          <NativeChatQueuedMessageList
            controller={controller(edited)}
            chatWorktreeId={null}
            editAttachTo={{ terminalTabId: 'queued-edit-fixture-tab', agent: 'claude', transport }}
          />
          <NativeChatComposer
            terminalTabId="queued-edit-fixture-tab"
            paneKey="queued-edit-fixture-pane"
            targetPtyId={null}
            agent="claude"
          />
        </NativeChatDock>
      </div>
    )
  })
}

export const wide = editing(1, 760)

/** An agent's card: its sender stays on the editing line, and the text wraps. */
export const narrowFromAgent = editing(0, 380)
