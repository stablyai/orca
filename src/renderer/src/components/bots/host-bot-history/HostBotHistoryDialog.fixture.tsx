import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { HostBotCopyHost } from '../../../../../shared/bots/host-bot-copy'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { HostBotHistoryDialog, HostBotHistoryDialogFrame } from './HostBotHistoryDialog'

const HOUR = 60 * 60_000
const AT = Date.UTC(2026, 11, 8, 15, 0)

const hosts: HostBotCopyHost[] = [
  {
    environmentId: 'env-pod-7',
    hostName: 'k8s-pool-7',
    gone: true,
    bots: [
      {
        environmentId: 'env-pod-7',
        botId: 'bot-triage',
        hostName: 'k8s-pool-7',
        copiedAt: AT,
        complete: true,
        definition: {
          name: 'Triage',
          agent: 'claude',
          specialty: 'Sorts new issues in the demo repo by area and asks for missing repro steps.',
          paused: false,
          avatar: null,
          avatarColor: null,
          automations: [
            {
              id: 'a1',
              name: 'Morning triage',
              prompt: 'Label new issues',
              enabled: true,
              rrule: 'FREQ=DAILY',
              timezone: 'UTC'
            },
            {
              id: 'a2',
              name: 'New PR check',
              prompt: 'Review new PRs',
              enabled: true,
              rrule: null,
              timezone: null
            }
          ]
        },
        runs: [
          {
            id: 'r3',
            automationId: 'a1',
            title: 'Morning triage',
            status: 'dispatched',
            at: AT,
            summary: null,
            error: null
          },
          {
            id: 'r2',
            automationId: 'a1',
            title: 'Morning triage',
            status: 'completed',
            at: AT - 24 * HOUR,
            summary:
              'Labeled 6 new issues (4 bug, 2 docs). Asked for repro steps on #12 and #15.\nNothing urgent.',
            error: null
          },
          {
            id: 'r1',
            automationId: 'a2',
            title: 'New PR check',
            status: 'dispatch_failed',
            at: AT - 30 * HOUR,
            summary: null,
            error: 'The worker on k8s-pool-7 was lost.'
          }
        ]
      },
      {
        environmentId: 'env-pod-7',
        botId: 'bot-notes',
        hostName: 'k8s-pool-7',
        copiedAt: AT,
        complete: false,
        definition: {
          name: 'Release notes',
          agent: 'codex',
          specialty: null,
          paused: false,
          avatar: null,
          avatarColor: null,
          automations: []
        },
        runs: []
      }
    ]
  }
]

const actions = {
  movePlaces: [
    { to: null, label: 'This computer' },
    { to: 'build-vm', label: 'build-vm' }
  ],
  busyBotKey: null,
  onMove: () => {},
  onDelete: () => {}
}

const frame = (open: boolean) => () => (
  <div className="h-[760px] bg-background">
    <HostBotHistoryDialogFrame
      open
      onOpenChange={() => {}}
      hosts={open ? hosts : [{ ...hosts[0], bots: [hosts[0].bots[1]] }]}
      failed={false}
      actions={actions}
    />
  </div>
)

export const removedHost = defineFixture({
  width: 720,
  render: frame(true),
  interact: async () => {
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] [data-slot="collapsible-trigger"]')
      ?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

export const olderHost = defineFixture({ width: 720, render: frame(false) })

async function waitFor(selector: string): Promise<HTMLElement> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = document.querySelector<HTMLElement>(selector)
    if (found) {
      return found
    }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error(`Missing ${selector}`)
}

// The real dialog over throwaway coordinator answers: ⋯ › This computer opens the move confirm.
export const moveConfirm = defineFixture({
  width: 720,
  setup: () =>
    stubBots([], undefined, {
      results: {
        'bots.hostCopies.list': { hosts },
        'orchestration.runsOnChoices': { fleetOn: false }
      }
    }),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="h-[760px] bg-background">
        <HostBotHistoryDialog open onOpenChange={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  ),
  interact: async () => {
    const trigger = await waitFor('[role="dialog"] button[aria-label="Actions for Triage"]')
    trigger.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: 'mouse'
      })
    )
    const items = await waitFor('[role="menu"] [role="menuitem"]')
    items.click()
    await waitFor('[role="alertdialog"], [data-slot="dialog-content"] dl')
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
