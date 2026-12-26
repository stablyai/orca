import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  base,
  clickWhenShown,
  named,
  Panel,
  settle,
  stub
} from '../connectors/bot-connectors-host-fixture'
import { openBotConnectorPage } from '@/lib/bots/settings/bot-connector-page'
import type { BotOwnTool } from '../../../../../shared/bot-tools'

const tool: BotOwnTool = {
  name: 'gateway-example-com',
  detail: 'https://gateway.example.com/mcp?connection=notes',
  remote: false,
  signIn: { state: 'signed-in', limited: false }
}

const renamed = 'team-notes'

function setup(): void {
  openBotConnectorPage(null)
  const owned = [tool]
  stub({ linearLinked: false, composio: false, owned })
  const call = window.api.runtime.call
  Reflect.set(window.api.runtime, 'call', async (...args: Parameters<typeof call>) => {
    if (args[0].method === 'bots.tools.update') {
      owned[0] = { ...tool, name: renamed }
      return { ok: true, result: { tool: owned[0] } }
    }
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

async function openEditor(): Promise<void> {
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

export const editFromMenu = defineFixture({
  width: 720,
  setup,
  render: () => <Panel bot={base} />,
  interact: openEditor
})

export const renameFromPage = defineFixture({
  width: 420,
  setup,
  render: () => <Panel bot={base} />,
  interact: async () => {
    await openEditor()
    const input = document.querySelector<HTMLInputElement>('#bot-tool-name')
    if (!input) {
      throw new Error('The editor has no Server name field.')
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, renamed)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle(100)
    input.form?.requestSubmit()
    await settle(600)
  }
})
