// Local webhooks on a host signed out of Orca Cloud: webhook rules save and Copy URL gives the Public
// URL, while the events that still come through Orca Cloud keep their sign-in refusal.
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { botEventTriggerRefusal } from '../../../shared/bot-event-sources'
import type { Bot } from '../../../shared/bot-types'
import { makeTestBot } from '../../../shared/bots/core/bot.test-fixture'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { AutomationWebhookSaves } from '../automation-webhook-saves'
import { WebhookHostService } from '../webhook-host-service'
import { installLocalWebhooks, type LocalWebhooks } from './local-webhooks-install'
import { LocalWebhookStore } from './local-webhook-store'
import { listenOnLoopback, webhookAutomation } from './local-webhook.test-fixture'

let dir: string | undefined
let installed: LocalWebhooks | undefined
let service: WebhookHostService | undefined
afterEach(() => {
  service?.stop()
  installed?.stop()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const BOT: Bot = makeTestBot({ id: 'bot-1', name: 'Scout' })

async function signedOutHost(settings: Partial<GlobalSettings>) {
  dir = mkdtempSync(join(tmpdir(), 'local-webhooks-signed-out-'))
  const hook = await new LocalWebhookStore(dir).mint('op-1', 'auto-1', BOT.id)
  const probe = createServer()
  const port = await listenOnLoopback(probe)
  await new Promise((resolve) => probe.close(resolve))
  installed = installLocalWebhooks({
    userDataPath: dir,
    settings: () => ({ localWebhooksPort: port, ...settings }),
    onSettingsChanged: () => () => {},
    automations: () => [],
    bots: () => [],
    modeChanged: () => {}
  })
  const routes = installed.routes
  service = new WebhookHostService({
    userDataPath: dir,
    account: () => 'local-webhooks',
    cloud: () => ({
      status: () => 'signed-out',
      cloudFeatures: () => null,
      withConnection: async (run) => await run(),
      call: async () => {
        throw new Error('no Orca Cloud: signed out')
      }
    }),
    local: routes,
    automations: {
      list: () => [webhookAutomation(hook)],
      runs: () => [],
      setTriggers: () => {},
      remove: () => {}
    },
    botFolder: () => null,
    botFolders: () => [],
    botExists: () => true,
    newerAgentBotIds: () => new Set(),
    bot: () => undefined,
    notifyOwner: () => {},
    runForEvent: async () => null
  })
  const saves = new AutomationWebhookSaves()
  saves.set(service)
  return {
    hook,
    service,
    refusal: (on: Parameters<typeof botEventTriggerRefusal>[1]) =>
      botEventTriggerRefusal(saves.hearing(BOT), on)
  }
}

describe('local webhooks on a host signed out of Orca Cloud', () => {
  it('admits a webhook rule but still refuses a Slack one', async () => {
    const { refusal } = await signedOutHost({ localWebhooksEnabled: true })
    expect(refusal([{ source: 'webhook', event: 'call' }])).toBeNull()
    expect(refusal([{ source: 'slack', event: 'mentioned' }])).toContain(
      "isn't signed in to Orca Cloud, and Slack events reach Scout through Orca Cloud"
    )
  })

  it('refuses a webhook rule as upstream does while local webhooks are off', async () => {
    const { refusal } = await signedOutHost({})
    expect(refusal([{ source: 'webhook', event: 'call' }])).toContain(
      'and webhooks reach Scout through Orca Cloud, so nothing was saved'
    )
  })

  it("copies the hook's URL in its Public URL form", async () => {
    const { hook, service } = await signedOutHost({
      localWebhooksEnabled: true,
      localWebhooksPublicUrl: 'https://webhooks.example.net/'
    })
    expect(await service.reveal(hook.hookId)).toEqual({
      key: hook.key,
      url: `https://webhooks.example.net/hooks/${hook.hookId}/${hook.key}`
    })
  })
})
