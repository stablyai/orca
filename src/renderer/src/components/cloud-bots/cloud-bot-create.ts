// Create from New bot → Orca Cloud: the bot, then the creator's consent to run it on their Claude
// login, then its setup checks. The bot exists from the first step, so a later failure still opens
// its page, where Settings shows what's missing.
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsCall, mutation } from './cloud-bots-call'
import { NEW_CLOUD_BOT_AGENT } from './cloud-bot-login-provider'
import { cloudBotPolicyInput, type CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'

export type CloudBotCreated = { botId: string; name: string; checkId?: string }

export async function createCloudBot({
  name,
  instructions,
  form
}: {
  name: string
  instructions: string
  form: Pick<CloudBotNewBotForm, 'repo' | 'environment' | 'values' | 'secrets'>
}): Promise<{ ok: true; value: CloudBotCreated } | { ok: false; error: CloudBotsFailure }> {
  const policy = cloudBotPolicyInput(form, instructions)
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
    // The login the policy names, so the two never disagree.
    body: {
      ...mutation(),
      agent: policy.payer.kind === 'agent_login' ? policy.payer.agent : NEW_CLOUD_BOT_AGENT
    }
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
