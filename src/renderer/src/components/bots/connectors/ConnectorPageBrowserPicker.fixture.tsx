import { defineFixture } from '../../../component-fixtures/component-fixture'
import { connectorBrowserChoices } from '@/lib/bots/connectors/connector-page-browser-policy'
import { ConnectorPageBrowserPicker } from './ConnectorPageBrowserPicker'

const bot = { id: 'example-bot', hostId: 'local' } as const

export const localMenu = defineFixture({
  width: 520,
  render: () => (
    <div className="min-h-52 p-6">
      <ConnectorPageBrowserPicker
        bot={bot}
        url="https://api.slack.com/apps"
        service="Slack"
        label="Get config token"
        choices={connectorBrowserChoices('paste', bot)}
      />
    </div>
  ),
  interact: (frame) => {
    frame
      .querySelector('[aria-label="Open in…"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
  }
})
