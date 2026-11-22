// Create from New bot → Orca Cloud: the bot, then the creator's consent to run it on their Claude
// login, then its setup checks. The bot exists from the first step, so a later failure still opens
// its page, where Settings shows what's missing.
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsCall, mutation } from './cloud-bots-call'
import { cloudBotPolicyInput, type CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import type { CloudBotTemplate } from './cloud-bot-template'

export type CloudBotCreated = { botId: string; name: string; checkId?: string }

export async function createCloudBot({
  name,
  instructions,
  form,
  template
}: {
  name: string
  instructions: string
  form: Pick<CloudBotNewBotForm, 'repo' | 'environment' | 'values'>
  template?: CloudBotTemplate
}): Promise<{ ok: true; value: CloudBotCreated } | { ok: false; error: CloudBotsFailure }> {
  const policy = cloudBotPolicyInput(form, instructions, template)
  if (!policy) {
    return { ok: false, error: { code: 'invalid_params', status: null } }
  }
  const created = await cloudBotsCall('createBot', { body: { ...mutation(), name, policy } })
  if (!created.ok) {
    return created
  }
  const { botId } = created.value.bot
  // Consent is the holder's own act: this PUT, made by the creator (DESIGN 6.5.1).
  const consent = await cloudBotsCall('putAgentLogin', {
    botId,
    body: { ...mutation(), agent: 'claude' }
  })
  const checks = consent.ok
    ? await cloudBotsCall('startSetupChecks', { botId, body: mutation() })
    : null
  return {
    ok: true,
    value: {
      botId,
      name: created.value.bot.name,
      checkId: checks?.ok ? checks.value.checkId : undefined
    }
  }
}
