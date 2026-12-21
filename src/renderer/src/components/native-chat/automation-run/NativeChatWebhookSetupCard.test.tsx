// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../../../../shared/automation-event-triggers'
import { webhookRuleId } from '../../../../../shared/connector-webhook-contract'
import { automationWebhookUrlCopy } from '../../bots/webhooks/automation-webhook-url'
import {
  setWebhookHostTransportForTests,
  webhookErrorCode
} from '../../bots/webhooks/webhook-host-client'
import { webhookSummaryFixture } from '../../bots/webhooks/webhook-summary.test-fixture'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { NativeChatVisualOwnerContext } from '../media/visuals/native-chat-visual-owner'
import { resolveAutomationSavedHostTarget } from './automation-saved-target'
import { NativeChatAutomationSavedRow } from './NativeChatAutomationSavedRow'

const HOOK = 'wh_SetupCardTest001'
// A hook the host no longer has: its read fails.
const GONE = 'wh_SetupCardGone001'
const URL = `https://connector.orca.dev/hooks/${HOOK}/secret-key`
const writes: string[] = []
const reveals: unknown[] = []

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  writes.length = 0
  reveals.length = 0
  setWebhookHostTransportForTests(async (target, method, params) => {
    if ('hookId' in params && params.hookId === GONE) {
      throw new Error('webhook_not_found')
    }
    if (method === 'webhooks.card') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers webhooks.card, whose result is a WebhookSummary.
      return webhookSummaryFixture({ hookId: HOOK }) as never
    }
    if (method === 'webhooks.reveal') {
      reveals.push(target)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers webhooks.reveal, whose result is a WebhookKey.
      return { url: URL, key: 'secret-key' } as never
    }
    throw new Error(`unexpected ${method}`)
  })
  vi.stubGlobal('api', {
    ...window.api,
    ui: {
      ...window.api?.ui,
      writeSecretClipboardText: async (text: string) => {
        writes.push(text)
        return { clearsLater: true }
      }
    }
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setWebhookHostTransportForTests(null)
  vi.unstubAllGlobals()
})

const automation = {
  id: 'auto-1',
  name: 'Failed payment follow-up',
  enabled: true,
  nextRunAt: 0,
  updatedAt: 0,
  ...EVENT_ONLY_SCHEDULE,
  workspaceId: null,
  on: [{ id: webhookRuleId(HOOK), source: 'webhook' as const, event: 'call' as const }],
  bot: { botId: 'bot-1' }
}

const OWNER = { target: { kind: 'local' }, sessionId: 's1', worktreeId: 'folder:fw-1' } as const
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
function renderSaved(hookId: string): void {
  act(() =>
    root.render(
      <NativeChatVisualOwnerContext.Provider value={OWNER}>
        <NativeChatAutomationSavedRow
          saved={{
            change: 'created',
            resultsTo: 'chat',
            automation: {
              ...automation,
              on: [{ id: webhookRuleId(hookId), source: 'webhook', event: 'call' }]
            }
          }}
          timestamp={0}
        />
      </NativeChatVisualOwnerContext.Provider>
    )
  )
}
const copyButton = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === 'Copy URL')

it('draws a created webhook automation with Copy URL in view, and copies the key-bearing URL', async () => {
  act(() =>
    root.render(
      <NativeChatVisualOwnerContext.Provider value={OWNER}>
        <NativeChatAutomationSavedRow
          saved={{ change: 'created', resultsTo: 'chat', automation }}
          timestamp={0}
        />
      </NativeChatVisualOwnerContext.Provider>
    )
  )
  await settle()
  // Nothing to open first: the button is on the card itself.
  expect(container.querySelector('[aria-expanded="true"]')).toBeNull()
  const button = copyButton()
  expect(button?.disabled).toBe(false)

  act(() => button!.click())
  await settle()
  await settle()
  expect(writes).toEqual([URL])
  expect(container.textContent).toContain('✓ URL copied')
  expect(container.textContent).not.toContain(URL)
})

it('copies from the automation bot’s own host, and offers nothing for an automation no hook starts', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the copy reads only a bot's id, name and host.
  const bot = { id: 'bot-1', name: 'billing', hostId: 'local' } as never
  expect(automationWebhookUrlCopy({ ...automation, on: [] }, [bot])).toBeNull()
  expect(automationWebhookUrlCopy(automation, [])).toBeNull()

  automationWebhookUrlCopy(automation, [bot])?.()
  await settle()
  await settle()
  expect(reveals).toEqual([{ kind: 'local' }])
  expect(writes).toEqual([URL])
})

it('offers no key panel when the hook cannot be read', async () => {
  renderSaved(GONE)
  await settle()
  expect(copyButton()).toBeDefined()
  expect(container.textContent).not.toContain('Key and signing secret')
})

it('routes Copy URL on a cross-host webhook automation card to the target paired environment', async () => {
  const REMOTE_HOOK = 'wh_SetupCardTest002'
  act(() =>
    root.render(
      <NativeChatVisualOwnerContext.Provider value={OWNER}>
        <NativeChatAutomationSavedRow
          saved={{
            change: 'created',
            resultsTo: 'chat',
            host: {
              environmentId: 'env-orca-ha',
              installationId: 'inst-orca-ha',
              label: 'orca-ha',
              botName: 'Alert Triage'
            },
            automation: {
              ...automation,
              on: [{ id: webhookRuleId(REMOTE_HOOK), source: 'webhook', event: 'call' }]
            }
          }}
          timestamp={0}
        />
      </NativeChatVisualOwnerContext.Provider>
    )
  )
  await settle()
  const button = copyButton()
  expect(button?.disabled).toBe(false)

  act(() => button!.click())
  await settle()
  await settle()
  expect(reveals).toEqual([{ kind: 'environment', environmentId: 'env-orca-ha' }])
  expect(writes).toEqual([URL])
})

it('resolves cross-host targets by installationId and returns null when the paired server is missing', () => {
  const statuses = new Map([
    [
      'env-relayed-ha',
      {
        snapshot: {
          status: { hostDescriptor: { installationId: 'inst-orca-ha' } }
        }
      }
    ]
  ])
  expect(
    resolveAutomationSavedHostTarget({
      ownerTarget: { kind: 'local' },
      host: {
        environmentId: 'env-other-id',
        installationId: 'inst-orca-ha',
        label: 'orca-ha'
      },
      environments: [{ id: 'env-relayed-ha', name: 'orca-ha' }],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime status map for unit test.
      statuses: statuses as never,
      ownInstallationId: 'inst-mac-studio'
    })
  ).toEqual({ kind: 'environment', environmentId: 'env-relayed-ha' })

  expect(
    resolveAutomationSavedHostTarget({
      ownerTarget: { kind: 'local' },
      host: {
        environmentId: 'env-missing',
        installationId: 'inst-missing',
        label: 'orca-ha'
      },
      environments: [{ id: 'env-other', name: 'other-server' }],
      statuses: new Map(),
      ownInstallationId: 'inst-mac-studio'
    })
  ).toBeNull()
})

it('maps unreachable paired-host and legacy runtime_error webhook failures cleanly', () => {
  const rpcError = (code: string, message: string) =>
    new RuntimeRpcCallError({ id: 'rpc-1', ok: false, error: { code, message } })
  expect(webhookErrorCode(rpcError('remote_runtime_unavailable', 'offline'))).toBe('host_offline')
  expect(webhookErrorCode(rpcError('runtime_error', 'webhook_not_found'))).toBe('webhook_not_found')
  expect(webhookErrorCode(rpcError('runtime_error', 'webhooks_unavailable'))).toBe(
    'webhooks_unavailable'
  )
})
