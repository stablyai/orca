import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  HOME_ROTATION_FRAME_KIND,
  type HomeRotationReceipt
} from '#shared/agent-session/journal/previous-home-note'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { NativeChatForkedFromContext } from '../actions/native-chat-fork-context'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'
import type { NativeChatTextBlock } from '../../../../../../shared/native-chat/native-chat-types'

const open = (): void => {}

function divider(
  sourceName: string,
  flags: { sourceForked?: true; sourceMissing?: true; sourceKeepsSchedules?: true } = {}
): NativeChatTextBlock {
  return {
    type: 'text',
    text: `Forked from ${sourceName}`,
    presentation: 'forked-from',
    forkedFrom: { sessionId: 'source', ...flags }
  }
}

function Row({
  label,
  block,
  canOpen = true
}: {
  label: string
  block: NativeChatTextBlock
  canOpen?: boolean
}): React.JSX.Element {
  return (
    <div className="space-y-1">
      <div className="text-2xs text-muted-foreground">{label}</div>
      <NativeChatForkedFromContext.Provider value={canOpen ? open : undefined}>
        <NativeChatNoticeRow block={block} />
      </NativeChatForkedFromContext.Provider>
    </div>
  )
}

function Surface({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="native-chat-appearance space-y-4 bg-background p-4 text-chat-foreground">
      {children}
    </div>
  )
}

function Receipt({ receipt, canOpen = true }: { receipt: HomeRotationReceipt; canOpen?: boolean }) {
  const head = JSON.stringify(receipt)
  return (
    <NativeChatForkedFromContext.Provider value={canOpen ? open : undefined}>
      <NativeChatNoticeRow
        block={{
          type: 'text',
          presentation: 'previous-home',
          text: 'Previous Home Chat',
          providerFrame: {
            provider: 'orca',
            kind: HOME_ROTATION_FRAME_KIND,
            payload: { head, byteLength: head.length, digest: 'synthetic', truncated: false }
          }
        }}
        messageId={agentJournalItemKey({
          provider: 'orca',
          clientMessageId: 'previous-home:sample-session'
        })}
      />
    </NativeChatForkedFromContext.Provider>
  )
}

export const receipt = defineFixture({
  width: 560,
  render: () => (
    <Surface>
      <Receipt receipt={{ sequence: 7, contextPercent: 81, openItems: 3, resumedItems: 2 }} />
    </Surface>
  )
})

export const receiptNarrow = defineFixture({
  width: 300,
  render: () => (
    <Surface>
      <Receipt receipt={{ sequence: 7, contextPercent: 81, openItems: 1, resumedItems: 1 }} />
      <Receipt receipt={{ sequence: 8, openItems: 0 }} canOpen={false} />
    </Surface>
  )
})

export const previousHome = defineFixture({
  width: 460,
  render: () => (
    <Surface>
      <NativeChatForkedFromContext.Provider value={open}>
        <NativeChatNoticeRow
          block={{ type: 'text', presentation: 'previous-home', text: 'Previous Home Chat' }}
          messageId={agentJournalItemKey({
            provider: 'orca',
            clientMessageId: 'previous-home:sample-session'
          })}
        />
      </NativeChatForkedFromContext.Provider>
    </Surface>
  )
})

export const states = defineFixture({
  width: 640,
  render: () => (
    <Surface>
      <Row label="Source available" block={divider('Annotate capabilities')} />
      <Row
        label="Fork of a fork"
        block={divider('Annotate capabilities', { sourceForked: true })}
      />
      <Row
        label="Source unknown to its host"
        block={divider('another chat', { sourceMissing: true })}
      />
      <Row label="Host disconnected" block={divider('Annotate capabilities')} canOpen={false} />
      <Row
        label="Long source name"
        block={divider(
          'Investigate why the remote worktree sync stalls after reconnecting overnight'
        )}
      />
    </Surface>
  )
})

export const schedules = defineFixture({
  width: 640,
  render: () => (
    <Surface>
      <Row
        label="Original keeps its scheduled tasks"
        block={divider('Watch the nightly build', { sourceKeepsSchedules: true })}
      />
      <Row
        label="Original deleted"
        block={divider('another chat', { sourceMissing: true, sourceKeepsSchedules: true })}
      />
    </Surface>
  )
})

export const focused = defineFixture({
  width: 640,
  render: () => (
    <Surface>
      <Row label="Keyboard focus" block={divider('Annotate capabilities')} />
    </Surface>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.focus()
  }
})
