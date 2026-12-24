// Connect Slack where an admin has to approve the bot by itself, through the real setup: what the
// cloud answers to each `adminRequest`, and the real buttons.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import { clickWhenShown, empty, settle, stub } from '../bot-connectors-host-fixture'
import { BotSlackSetupDialog } from './BotSlackSetupDialog'

type Approval = 'needed' | 'requested' | 'denied'

const scene = (offer: Approval, interact?: () => Promise<unknown>) => {
  const bot: Bot = { ...empty, id: `bot-admin-${offer}`, name: 'Scout' }
  return defineFixture({
    width: 720,
    setup: () => {
      stub({ linearLinked: false, composio: false })
      publishBots([bot])
      Reflect.set(window.api, 'botSlack', {
        members: async () => ({ ok: false, error: 'fixture' }),
        state: async () => ({
          ok: true,
          value: {
            state: 'not_created',
            viaOrca: [{ teamId: 'T1', teamName: 'Acme', step: 'ready' }]
          }
        }),
        setUpApp: async (args: { adminRequest?: string }) => ({
          ok: true,
          value: {
            appId: 'A1',
            authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=fixture',
            expiresAt: Date.now() + 1_800_000,
            adminApproval: args.adminRequest === 'send' ? 'requested' : offer
          }
        })
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <BotSlackSetupDialog bot={bot} teamId="T1" open onOpenChange={() => {}} />
      </ConfirmationDialogProvider>
    ),
    interact: async () => {
      await settle(600)
      await interact?.()
      await settle(300)
    }
  })
}

export const needed = scene('needed')
export const asked = scene('needed', () =>
  clickWhenShown((button) => button.textContent === 'Ask your admin')
)
export const denied = scene('denied')
