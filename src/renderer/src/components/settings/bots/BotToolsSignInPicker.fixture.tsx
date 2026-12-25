import React from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { resetComposioClientForTest } from '@/components/bots/composio/composio-client'
import { resetBotToolSignInsForTest } from '@/components/bots/tools/bot-tools-client'
import { retryBotToolCheck } from '@/components/bots/tools/bot-tools-revision'
import { base, settle } from '@/components/bots/connectors/bot-connectors-host-fixture'
import type { BotOwnTool } from '../../../../../shared/bot-tools'
import type { Bot } from '../../../../../shared/bot-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { BotToolsSection } from './BotToolsSection'

const HOST_PAGE = 'https://mcp.acme-notes.example/authorize?client_id=orca&state=fixture'
const buildBox: PublicKnownRuntimeEnvironment = {
  id: 'build-box',
  name: 'build-box',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: 'build-box'
}
const pairedBot: Bot = stampBotHost('runtime:build-box', {
  ...base,
  id: 'bot-paired',
  name: 'Release Helper'
})
const acmeTool: BotOwnTool = {
  name: 'acme-notes',
  detail: 'https://mcp.acme-notes.example/mcp',
  remote: false,
  signIn: { state: 'signed-out' }
}

const pairedStore = {
  runtimeEnvironments: [buildBox],
  runtimeStatusByEnvironmentId: new Map([
    [
      'build-box',
      {
        status: createCompatibleRuntimeStatusResponse('build-box').result,
        checkedAt: 1
      }
    ]
  ])
}

function stubTools(bot: Bot): void {
  publishBots([bot])
  retryBotToolCheck()
  resetComposioClientForTest()
  resetBotToolSignInsForTest()
  Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  const handleCall = async ({ method }: { method: string }) => {
    switch (method) {
      case 'status.get':
        return createCompatibleRuntimeStatusResponse('build-box')
      case 'bots.list':
        return { ok: true, result: { bots: [bot] } }
      case 'bots.tools.list':
        return { ok: true, result: { agent: 'claude', own: [acmeTool], inherited: [] } }
      case 'bots.tools.problems':
        return { ok: true, result: { problems: {} } }
      case 'bots.composio.status':
        return { ok: true, result: { key: 'ok', limit: null, added: false } }
      case 'bots.composio.connections':
        return { ok: true, result: { connections: [], pending: [] } }
      case 'bots.tools.signIn.start':
        return {
          ok: true,
          result: {
            flowId: 'flow-1',
            revision: 1,
            expiresAt: Date.now() + 300_000,
            state: 'waiting',
            authorizationUrl: HOST_PAGE,
            redirectUri: 'http://127.0.0.1:41234/orca/app-callback'
          }
        }
      case 'bots.tools.signIn.wait':
        return new Promise(() => {})
      case 'bots.tools.signIn.cancel':
        return {
          ok: true,
          result: {
            flowId: 'flow-1',
            revision: 2,
            expiresAt: Date.now(),
            state: 'failed',
            code: 'cancelled'
          }
        }
      default:
        return { ok: false, error: { code: 'runtime_error', message: method } }
    }
  }
  Reflect.set(window.api, 'shell', { ...window.api.shell, openUrl: async () => undefined })
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    getStatus: async () => createCompatibleRuntimeStatusResponse('local-mac').result,
    call: handleCall
  })
  Reflect.set(window.api, 'runtimeEnvironments', {
    ...window.api.runtimeEnvironments,
    call: handleCall,
    // The bot's check is abortable, so it rides a subscription.
    subscribe: async (
      request: { method: string },
      { onResponse }: { onResponse: (response: unknown) => void }
    ) => {
      onResponse(await handleCall(request))
      return { unsubscribe: () => {} }
    }
  })
}

async function openPickerMenu(frame: HTMLElement): Promise<void> {
  for (let tries = 0; tries < 60; tries++) {
    const trigger = frame.querySelector<HTMLElement>('[aria-label="Open in…"]')
    if (trigger) {
      trigger.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
      await settle(150)
      return
    }
    await settle(50)
  }
  throw new Error('Sign-in browser picker trigger did not render')
}

function ToolsFrame({ bot, minHeight }: { bot: Bot; minHeight?: string }): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className={`bg-background p-4 ${minHeight ?? ''}`}>
        <BotToolsSection bot={bot} />
      </div>
    </ConfirmationDialogProvider>
  )
}

export const localMenu = defineFixture({
  width: 560,
  setup: () => stubTools(base),
  render: () => <ToolsFrame bot={base} minHeight="min-h-80" />,
  interact: openPickerMenu
})

export const pairedMenu = defineFixture({
  width: 560,
  store: pairedStore,
  setup: () => stubTools(pairedBot),
  render: () => <ToolsFrame bot={pairedBot} minHeight="min-h-80" />,
  interact: openPickerMenu
})

export const pairedRegularPaste = defineFixture({
  width: 560,
  store: pairedStore,
  setup: () => stubTools(pairedBot),
  render: () => <ToolsFrame bot={pairedBot} />,
  interact: async (frame) => {
    await openPickerMenu(frame)
    for (let tries = 0; tries < 40; tries++) {
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
        node.textContent?.includes('Regular browser on this computer')
      )
      if (item) {
        item.click()
        await settle(300)
        return
      }
      await settle(50)
    }
    throw new Error('Regular browser menu item did not appear')
  }
})
