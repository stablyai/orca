import { defineFixture } from '../../../component-fixtures/component-fixture'
import { base, clickWhenShown, named, Panel, settle, stub } from '../bot-connectors-host-fixture'
import { openBotConnectorPage } from '../bot-connector-page'
import type { BotOwnTool } from '../../../../../shared/bot-tools'

const tool: BotOwnTool = {
  name: 'gateway-example-com',
  detail: 'https://gateway.example.com/mcp?connection=notes',
  remote: false,
  signIn: { state: 'signed-in', limited: false }
}

function setup(): void {
  openBotConnectorPage(null)
  stub({ linearLinked: false, composio: false, owned: [tool] })
  const call = window.api.runtime.call
  Reflect.set(window.api.runtime, 'call', async (...args: Parameters<typeof call>) => {
    if (args[0].method === 'bots.tools.details') {
      return {
        ok: true,
        result: {
          version: 'a'.repeat(64),
          server: { name: tool.name, url: tool.detail, transport: 'http', headers: [] }
        }
      }
    }
    return call(...args)
  })
}

async function openMenu(): Promise<void> {
  await clickWhenShown(named('Gateway example com'))
  await settle(100)
  document
    .querySelector<HTMLElement>('button[aria-label="Gateway example com actions"]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await settle(200)
}

export const signedInMenu = defineFixture({
  width: 420,
  setup,
  render: () => <Panel bot={base} />,
  interact: openMenu
})

export const editFromMenu = defineFixture({
  width: 720,
  setup,
  render: () => <Panel bot={base} />,
  interact: async () => {
    await openMenu()
    const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === 'Edit'
    )
    if (!edit) {
      throw new Error('The connector menu has no Edit action.')
    }
    edit.click()
    await settle(400)
  }
})
