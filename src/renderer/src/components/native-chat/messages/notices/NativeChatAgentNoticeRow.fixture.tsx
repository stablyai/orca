import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  AGENT_NOTICE_FRAME_KIND,
  AGENT_NOTICE_PRESENTATION
} from '#shared/native-chat/transcript/notices/agent-notice'
import type { NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const NOTICES = [
  {
    severity: 'warning',
    title: 'Could not load your steering files',
    description: 'The folder .kiro/steering is not readable. The agent goes on without them.'
  },
  {
    severity: 'info',
    title: 'High demand, replies may be slow',
    description: 'More people than usual are using this model right now.'
  }
]

function block(notice: (typeof NOTICES)[number]): NativeChatTextBlock {
  const head = JSON.stringify(notice)
  return {
    type: 'text',
    text: notice.title,
    presentation: AGENT_NOTICE_PRESENTATION,
    providerFrame: {
      provider: 'kimi',
      kind: AGENT_NOTICE_FRAME_KIND,
      payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
    }
  }
}

function Notices(): React.JSX.Element {
  return (
    <div className="native-chat-appearance bg-chat-pane p-4">
      {NOTICES.map((notice) => (
        <NativeChatNoticeRow key={notice.title} messageId={notice.title} block={block(notice)} />
      ))}
    </div>
  )
}

export const atRest = defineFixture({ width: 620, render: () => <Notices /> })

export const narrowOpen = defineFixture({
  width: 340,
  render: () => <Notices />,
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[aria-expanded]')?.click()
  }
})
