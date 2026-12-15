import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationEventTrigger
} from '../../../../../shared/automation-event-triggers'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatAutomationSavedRow } from './NativeChatAutomationSavedRow'
import { NativeChatAutomationReceipt } from './NativeChatAutomationReceipt'
import { NativeChatVisualOwnerContext } from '../media/visuals/native-chat-visual-owner'

type Saved = NonNullable<NativeChatMessage['automationSaved']>

const HELP = 'slack:T1:C1'
const SLACK: AutomationEventTrigger = {
  id: 'on-1',
  source: 'slack',
  event: 'message',
  in: [HELP],
  names: { [HELP]: '#help' }
}
const WEEKDAYS = { dtstart: 0, rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0' }

function saved(id: string, name: string, extra: Partial<Saved['automation']> = {}): Saved {
  return {
    change: 'created',
    resultsTo: 'chat',
    automation: {
      id,
      name,
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      ...WEEKDAYS,
      workspaceId: null,
      bot: { botId: 'bot-1' },
      ...extra
    }
  }
}

const briefing = saved('auto-briefing', 'Morning briefing')
const weekly = saved('auto-weekly', 'Weekly summary', {
  enabled: false,
  rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=15;BYMINUTE=0'
})
const longName = saved(
  'auto-long',
  'A longer automation name for reviewing what changed across every open pull request'
)
const triage = saved('auto-triage', 'Triage help messages', { ...EVENT_ONLY_SCHEDULE, on: [SLACK] })

const OWNER = {
  target: { kind: 'local' },
  sessionId: 's1',
  worktreeId: 'folder:fw-1',
  tabId: 'tab-1'
} as const

function Chat({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <NativeChatVisualOwnerContext.Provider value={OWNER}>
      <div className="p-4">{children}</div>
    </NativeChatVisualOwnerContext.Provider>
  )
}

const four = [briefing, weekly, longName, triage].map((item) => ({ saved: item }))

export const one = defineFixture({
  width: 640,
  render: () => (
    <Chat>
      <NativeChatAutomationSavedRow saved={briefing} />
    </Chat>
  )
})

export const several = defineFixture({
  width: 640,
  render: () => (
    <Chat>
      <NativeChatAutomationReceipt items={four} />
    </Chat>
  )
})

export const severalNarrow = defineFixture({
  width: 232,
  render: () => (
    <Chat>
      <NativeChatAutomationReceipt items={four} />
    </Chat>
  )
})

export const createdAndUpdated = defineFixture({
  width: 640,
  render: () => (
    <Chat>
      <NativeChatAutomationReceipt
        items={[{ saved: briefing }, { saved: { ...weekly, change: 'updated' } }]}
      />
    </Chat>
  )
})
