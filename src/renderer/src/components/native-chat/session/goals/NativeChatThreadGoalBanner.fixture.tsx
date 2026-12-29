import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { workerDockFixturePane } from '../../tools/tasks/dock/worker-dock-pane-fixture'
import { RealComposer, Tray, running } from '../../tools/tasks/dock/worker-dock-stack-fixture'
import { NativeChatThreadGoalBanner } from './NativeChatThreadGoalBanner'
import { NativeChatGoalCheckNotice } from '../../messages/notices/NativeChatGoalCheckNotice'

const OBJECTIVE =
  "ok so the billing export, we need to get it off the old job and onto the new report service but honestly the main thing is nobody should notice, like if a customer pulls their October numbers before and after they have to be the same down to the cent. I think there's at least three places that still read the old one (the admin page, that nightly email thing Priya set up, maybe the partner API?? not sure, check) so find them all first before you touch anything. then move them one by one and compare the last 3 months each time, and if something is off by more than a cent don't just fix it, write down which account and month and both numbers and stop."
const LAST_CHECK =
  'Not satisfied: the admin page and the nightly email match for August to October. The partner API still reads the old export, and account A-2291 is off by 0.03 in September.'

type Variant = {
  open?: boolean
  checked?: boolean
  status?: 'active' | 'paused' | 'blocked'
  queue?: boolean
}

function scene(width: number, variant: Variant = {}) {
  const { open = false, checked = true, status = 'active', queue = false } = variant
  return defineFixture({
    width,
    render: () =>
      workerDockFixturePane(<Tray open={false} rows={running} />, queue ? 'queue' : undefined, {
        goal: (
          <NativeChatThreadGoalBanner
            goal={{
              objective: OBJECTIVE,
              status,
              tokenBudget: null,
              tokensUsed: 0,
              timeUsedSeconds: 2538,
              createdAt: 0,
              updatedAt: 0,
              ...(checked ? { checks: 8, lastCheck: LAST_CHECK } : {})
            }}
            pending={false}
            hostChanges
            sendUnavailable={false}
            isVisible={false}
            runningTurn={null}
            onChange={() => {}}
          />
        ),
        queued: 2,
        composer: <RealComposer />
      }),
    ...(open
      ? {
          interact: (frame: HTMLElement) =>
            frame.querySelector<HTMLElement>('[data-native-chat-thread-goal] button')?.click()
        }
      : {})
  })
}

export const collapsed = scene(768)
export const expanded = scene(768, { open: true })
export const unchecked = scene(768, { open: true, checked: false })
export const queued = scene(768, { open: true, queue: true })
export const paused = scene(768, { status: 'paused' })
export const blocked = scene(768, { status: 'blocked' })
export const narrowCollapsed = scene(360, { status: 'paused', queue: true })
export const narrowExpanded = scene(360, { open: true, queue: true })

export const endedGoalChecks = defineFixture({
  width: 720,
  render: () => (
    <div className="native-chat-appearance bg-background p-3">
      <NativeChatGoalCheckNotice text={'2\nNot satisfied: the verification is still pending.'} />
    </div>
  ),
  interact: (frame: HTMLElement) => frame.querySelector<HTMLElement>('summary')?.click()
})
