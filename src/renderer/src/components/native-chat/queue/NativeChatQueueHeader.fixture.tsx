import { useEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { NativeChatComposer } from '../composer/NativeChatComposer'
import {
  NativeChatOrcaStopContext,
  type NativeChatOrcaStopView
} from '../messages/notices/native-chat-orca-stop-context'
import { NativeChatDock } from '../pane/dock/NativeChatDock'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { StructuredAgentSessionQueuedMessagesController } from './use-structured-agent-session-queued-messages'
import { NativeChatQueuedMessageList } from './NativeChatQueuedMessageList'

/** `limit`: the host drops the limit's own pause. `limitPaused`: a person's Stop stays under it.
 *  `limitOtherAgent`: the next message goes to another agent, so Send all stays. */
type QueuePhase = 'paused' | 'limit' | 'limitPaused' | 'limitOtherAgent' | 'ended'
type QueueScene = { phase: QueuePhase; sendAll: boolean; width: number; run: number }

const FAR_RESET_MS = 60 * 60 * 1000
const TEXTS = ['Check the export on a narrow screen.', 'Keep the CSV column order.']

const stopView = (resetsAt: number | undefined): NativeChatOrcaStopView => ({
  hostLabel: null,
  remoteHost: false,
  continueAvailable: false,
  offeredTurnItemId: null,
  continueNow: () => {},
  usageLimitTurnItemId: null,
  continueUsageLimit: () => {},
  ...(resetsAt === undefined
    ? {}
    : { usageLimitCut: { turnItemId: 'turn-1', resetsAt }, queueUsageLimitContinueAt: resetsAt })
})

function sceneController(
  { phase, sendAll }: QueueScene,
  record: (action: string) => void
): StructuredAgentSessionQueuedMessagesController {
  const paused = phase === 'paused' || phase === 'limitPaused' || phase === 'limitOtherAgent'
  const act = (action: string) => async () => {
    record(action)
    return true
  }
  const cards = TEXTS.slice(0, sendAll ? 2 : 1).map((text, position): QueuedMessageCard => ({
    messageId: `message-${position}`,
    position,
    text,
    state: 'waiting',
    hold: paused ? 'queue-paused' : 'turn',
    resumeEligible: true,
    ...(phase === 'limitOtherAgent' ? { targetsOtherAgent: true } : {})
  }))
  return {
    cards,
    pause: paused ? { reason: 'stopped' } : null,
    queueCapable: true,
    clearCapable: true,
    queuePending: null,
    pending: () => null,
    resume: act('resume'),
    clear: act('clear'),
    steer: async () => {},
    remove: async () => {},
    edit: async () => {},
    editCapable: true,
    editor: undefined,
    steerHead: undefined,
    holds: () => false,
    agentMail: [],
    agentMailEditable: () => false,
    mailLeads: false,
    isWorking: false,
    stopping: false,
    ...(sendAll ? { sendAll: { block: undefined, send: act('sendAll') } } : {})
  }
}

/** Driven from outside through `window.__queueHeaderHarness`, so a phase changes in place. */
function QueueHeaderHarness() {
  const [scene, setScene] = useState<QueueScene>({
    phase: 'paused',
    sendAll: true,
    width: 560,
    run: 0
  })
  const [resetsAt] = useState(() => Date.now() + FAR_RESET_MS)
  const [actions] = useState<string[]>(() => [])
  useEffect(() => {
    Object.assign(window, {
      __queueHeaderHarness: {
        actions,
        show: (next: Partial<QueueScene>) =>
          flushSync(() => setScene((current) => ({ ...current, ...next })))
      }
    })
    return () => {
      Reflect.deleteProperty(window, '__queueHeaderHarness')
    }
  }, [actions])
  const limited = scene.phase.startsWith('limit')
  const view = useMemo(() => stopView(limited ? resetsAt : undefined), [limited, resetsAt])
  return (
    <NativeChatOrcaStopContext.Provider value={view}>
      <div
        data-native-chat-root="true"
        className="native-chat-appearance flex flex-col bg-chat-pane"
        style={{ ...nativeChatAppearanceStyle({}), width: scene.width, height: 640 }}
      >
        <div className="flex flex-1 flex-col justify-end p-4 text-sm text-chat-foreground">
          The export is ready for a final check.
        </div>
        <NativeChatDock>
          <NativeChatQueuedMessageList
            key={scene.run}
            controller={sceneController(scene, (action) => actions.push(action))}
            chatWorktreeId={null}
          />
          <NativeChatComposer
            terminalTabId="queue-header-fixture"
            paneKey="queue-header-fixture"
            targetPtyId={null}
            agent="codex"
          />
        </NativeChatDock>
      </div>
    </NativeChatOrcaStopContext.Provider>
  )
}

export const harness = defineFixture({ render: () => <QueueHeaderHarness /> })

export const german = defineFixture({
  setup: () =>
    useAppStore.setState((state) => ({
      settings: state.settings && { ...state.settings, uiLanguage: 'de' }
    })),
  render: () => <QueueHeaderHarness />
})
