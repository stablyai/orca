import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { NativeChatMessage, NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import { AGENT_SESSION_ORCA_STOP_PRESENTATION } from '#shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE
} from '#shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import {
  NativeChatOrcaStopContext,
  type NativeChatOrcaStopView
} from './native-chat-orca-stop-context'
import { withJoinedRestartRows } from '#shared/native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { nativeChatNoticeBlock } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const STOP_VIEW: NativeChatOrcaStopView = {
  hostLabel: 'Local Mac',
  remoteHost: false,
  continueAvailable: true,
  offeredTurnItemId: 'offered',
  continueNow: () => {},
  usageLimitTurnItemId: null,
  continueUsageLimit: () => {}
}

const orcaStop = (cause: 'update' | 'crash', turnItemId: string): NativeChatTextBlock => ({
  type: 'text',
  text: 'Orca stopped while this response was in progress.',
  tone: 'error',
  presentation: AGENT_SESSION_ORCA_STOP_PRESENTATION,
  orcaStop: { cause, turnItemId }
})

const BLOCKS: Record<string, NativeChatTextBlock> = {
  update: orcaStop('update', 'past'),
  continued: { type: 'text', text: AGENT_SESSION_RESTART_CONTINUATION_NOTE },
  crash: orcaStop('crash', 'offered'),
  warning: {
    type: 'text',
    text: AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE,
    tone: 'warning'
  },
  error: {
    type: 'text',
    text: 'Codex could not finish this response.',
    tone: 'error',
    providerFrame: {
      provider: 'codex',
      kind: 'notification:error',
      payload: {
        head: '{"message":"Provider diagnostic"}',
        byteLength: 33,
        digest: 'fixture',
        truncated: false
      }
    }
  }
}

const MESSAGES = Object.entries(BLOCKS).map(([id, block]): NativeChatMessage => ({
  id,
  role: 'system',
  blocks: [block],
  timestamp: null,
  source: 'transcript'
}))

// The restart pair folds into one notice, as in the transcript.
const ROWS = withJoinedRestartRows({
  messages: MESSAGES,
  turnKeys: MESSAGES.map(() => undefined)
}).messages.flatMap(({ id, blocks }) => {
  const block = nativeChatNoticeBlock(blocks)
  return block ? [{ id, block }] : []
})

function Notices(): React.JSX.Element {
  return (
    <NativeChatOrcaStopContext.Provider value={STOP_VIEW}>
      <div className="native-chat-appearance space-y-3 bg-chat-pane p-4">
        {ROWS.map(({ id, block }) => (
          <NativeChatNoticeRow key={id} messageId={id} block={block} />
        ))}
      </div>
    </NativeChatOrcaStopContext.Provider>
  )
}

export const tones = defineFixture({ width: 680, render: () => <Notices /> })

export const detailsOpen = defineFixture({
  width: 680,
  render: () => <Notices />,
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[aria-expanded]')?.click()
  }
})

export const narrowDetailsOpen = defineFixture({
  width: 340,
  render: () => <Notices />,
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[aria-expanded]')?.click()
  }
})
