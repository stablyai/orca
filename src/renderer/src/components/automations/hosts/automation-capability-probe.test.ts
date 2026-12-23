import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import { AUTOMATION_SHOW_RUN_CHAT_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'

const host = vi.hoisted((): { capabilities: string[] } => ({ capabilities: [] }))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  getRuntimeEnvironmentStatus: async () => ({ capabilities: host.capabilities })
}))

import {
  assertAuthorityCapability,
  prepareAutomationLaunchSetup,
  resetAutomationCapabilityProbes
} from './automation-capability-probe'

afterEach(resetAutomationCapabilityProbes)

it("refuses to list each run's chat on a host that can't, even one just downgraded", async () => {
  const authority = { kind: 'runtime', environmentId: 'env-1', pairingRevision: 0 } as const
  const bot: AutomationBotTarget = {
    botId: 'bot-1',
    runsIn: 'new',
    resultsTo: 'none',
    showRunChat: true
  }
  host.capabilities = [AUTOMATION_SHOW_RUN_CHAT_RUNTIME_CAPABILITY]
  await assertAuthorityCapability(authority, AUTOMATION_SHOW_RUN_CHAT_RUNTIME_CAPABILITY, 'old')
  await expect(prepareAutomationLaunchSetup(authority, { bot })).resolves.toEqual({ bot })

  host.capabilities = []
  await expect(prepareAutomationLaunchSetup(authority, { bot })).rejects.toThrow('too old to list')
  const nowhere = { ...bot, showRunChat: undefined }
  await expect(prepareAutomationLaunchSetup(authority, { bot: nowhere })).resolves.toBeTruthy()
})
