import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { createMembershipStore } from '../../../../../shared/collections/membership-store'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatWorkingStatus } from '../conversation/turns/NativeChatWorkingStatus'
import { queue, workerDockFixturePane } from '../tools/tasks/dock/worker-dock-pane-fixture'
import { RealComposer, Tray, running } from '../tools/tasks/dock/worker-dock-stack-fixture'
import { NativeChatUsageLimitDock } from '../usage/NativeChatUsageLimitDock'
import {
  UsageLimitFixtureProviders,
  usageLimitFixtureMessages,
  type UsageLimitFixtureState
} from '../usage/native-chat-usage-limit-fixture-state'
import {
  NativeChatWaitingAgentMailContext,
  NativeChatWaitingAgentMailRowsContext,
  type NativeChatWaitingAgentMail
} from './NativeChatWaitingAgentMailActions'
import { NativeChatWaitingAgentMailRows } from './NativeChatWaitingAgentMailRows'

// Dev-only: the queue tray in each state it takes, in a chat pane with its neighbours (item 2922).
type Scene = {
  /** The usage-limit card shows, with Orca's own continue scheduled or off. */
  limit?: 'auto' | 'off' | 'back' | 'unknown'
  pause?: 'stopped' | 'failed'
  queued: number
  long?: boolean
  /** Another agent's message waits in the transcript. */
  mail?: boolean
}

const TEXTS = [
  'Check the release notes before the build.',
  'Then open the PR against main and ask for a review.',
  'Also try the light theme at the narrow width.'
]
const LONG =
  'Rebase on main, rerun the flaky settings test three times, and if it still fails write down which step stalls and what the log says before changing anything else.'

const limitOff: UsageLimitFixtureState = { agent: 'Claude', window: 'session', resetIn: 134 }
const limitAuto: UsageLimitFixtureState = { ...limitOff, auto: 'scheduled' }
/** The reset has passed with auto-continue off: the card offers Continue. */
const limitBack: UsageLimitFixtureState = { ...limitOff, resetIn: -1 }
/** The provider named no reset: nothing proves the limit still holds. */
const limitUnknown: UsageLimitFixtureState = { agent: 'Claude', window: 'session' }
const USAGE = { auto: limitAuto, off: limitOff, back: limitBack, unknown: limitUnknown }

const noop = async (): Promise<void> => {}
const mailActions: NativeChatWaitingAgentMail = {
  steer: noop,
  remove: noop,
  edit: noop,
  pending: () => null,
  isWorking: false,
  steerHeld: false,
  editable: createMembershipStore(() => true)
}
const today = new Date().setHours(14, 10, 0, 0)
const MAIL: NativeChatMessage[] = [
  {
    id: 'fixture-waiting-mail',
    role: 'user',
    source: 'transcript',
    queuedMessageId: 'fixture-waiting-mail',
    queued: true,
    blocks: [{ type: 'text', text: 'Docs draft is ready for a second pass.' }],
    timestamp: today,
    from: {
      kind: 'agent',
      senders: [
        {
          name: 'Docs helper',
          party: { address: 'dispatch:docs-helper', terminalHandle: null, orcaSessionId: null }
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'term_recipient',
        dispatchId: null,
        messages: []
      }
    }
  }
]

function TranscriptEnd({ mail }: { mail: boolean }) {
  return (
    <>
      <NativeChatWorkingStatus startedAt={today} workedSeconds={0} verdict="failure" />
      {mail ? (
        <NativeChatWaitingAgentMailContext.Provider value={mailActions}>
          <NativeChatWaitingAgentMailRowsContext.Provider value={MAIL}>
            <NativeChatWaitingAgentMailRows />
          </NativeChatWaitingAgentMailRowsContext.Provider>
        </NativeChatWaitingAgentMailContext.Provider>
      ) : null}
    </>
  )
}

function controller({ queued, long, pause }: Scene) {
  const base = queue(0)
  const texts = long ? [LONG, ...TEXTS] : TEXTS
  return {
    ...base,
    isWorking: false,
    cards: texts.slice(0, queued).map((text, position) => ({
      messageId: `fixture-tray-${position}`,
      position,
      state: 'waiting' as const,
      hold: 'queue-paused' as const,
      text
    })),
    pause: pause ? { reason: pause } : null,
    // The queue can be sent together; the tray offers it unless a usage limit still holds.
    sendAll: { block: undefined, send: async () => true }
  }
}

function scene(width: number, shown: Scene) {
  const usage = USAGE[shown.limit ?? 'off']
  return defineFixture({
    render: () => (
      <div style={{ width }}>
        <UsageLimitFixtureProviders state={usage} active={shown.limit !== undefined}>
          {(block) => (
            <NativeChatUsageLimitDock
              messages={usageLimitFixtureMessages(block)}
              agentName={usage.agent}
              joinTo="composer"
            >
              {workerDockFixturePane(<Tray open={false} rows={running} />, 'queue', {
                hosted: true,
                dockTranscript: true,
                composer: <RealComposer />,
                transcriptEnd: <TranscriptEnd mail={shown.mail === true} />,
                queueController: controller(shown)
              })}
            </NativeChatUsageLimitDock>
          )}
        </UsageLimitFixtureProviders>
      </div>
    )
  })
}

const SCENES: Record<string, Scene> = {
  limitMail: { limit: 'auto', queued: 0, mail: true },
  limitAuto1: { limit: 'auto', queued: 1 },
  limitAuto3: { limit: 'auto', queued: 3 },
  limitOff1: { limit: 'off', queued: 1 },
  limitOff3: { limit: 'off', queued: 3 },
  limitBack2: { limit: 'back', queued: 2 },
  limitBackMail: { limit: 'back', queued: 0, mail: true },
  limitUnknown2: { limit: 'unknown', queued: 2 },
  stopped3: { pause: 'stopped', queued: 3 },
  failed1: { pause: 'failed', queued: 1 },
  stoppedMail: { pause: 'stopped', queued: 0, mail: true },
  longText: { limit: 'auto', queued: 2, long: true }
}

export const limitMail320 = scene(320, SCENES.limitMail)
export const limitMail1280 = scene(1280, SCENES.limitMail)
export const limitAuto1_320 = scene(320, SCENES.limitAuto1)
export const limitAuto1_1280 = scene(1280, SCENES.limitAuto1)
export const limitAuto3_320 = scene(320, SCENES.limitAuto3)
export const limitAuto3_1280 = scene(1280, SCENES.limitAuto3)
export const limitOff1_320 = scene(320, SCENES.limitOff1)
export const limitOff1_1280 = scene(1280, SCENES.limitOff1)
export const limitOff3_320 = scene(320, SCENES.limitOff3)
export const limitOff3_1280 = scene(1280, SCENES.limitOff3)
export const limitUnknown2_320 = scene(320, SCENES.limitUnknown2)
export const limitUnknown2_1280 = scene(1280, SCENES.limitUnknown2)
export const limitBackMail320 = scene(320, SCENES.limitBackMail)
export const limitBackMail1280 = scene(1280, SCENES.limitBackMail)
export const limitBack2_320 = scene(320, SCENES.limitBack2)
export const limitBack2_1280 = scene(1280, SCENES.limitBack2)
export const stopped3_320 = scene(320, SCENES.stopped3)
export const stopped3_1280 = scene(1280, SCENES.stopped3)
export const failed1_320 = scene(320, SCENES.failed1)
export const failed1_1280 = scene(1280, SCENES.failed1)
export const stoppedMail320 = scene(320, SCENES.stoppedMail)
export const longText320 = scene(320, SCENES.longText)
export const longText1280 = scene(1280, SCENES.longText)

// Clear left some messages behind: the toast a press shows then, over a stopped queue.
function clearPartlyFailed(width: number) {
  const base = scene(width, SCENES.stopped3)
  return defineFixture({
    ...base,
    interact: async () => {
      toast.error(
        translate(
          'components.native-chat.queuedMessages.clearPartlyFailed',
          "Couldn't clear all messages."
        )
      )
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  })
}
export const clearPartlyFailed320 = clearPartlyFailed(320)
export const clearPartlyFailed1280 = clearPartlyFailed(1280)
