// Finds listed updates Orca would install itself once the user chooses the default-on Auto-update.

import type { AgentCliUpdate } from '../../shared/agent-launch/installation/agent-cli-update'
import { agentCliUpdateSettingsForMode } from '../../shared/updater/agent-cli-update-mode'
import type { AgentCliConsentOwner } from '../runtime/host-runtime-capabilities'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  canRecordAgentCliAttempt,
  readAgentCliAutoUpdateAttempt
} from './agent-cli-auto-update-attempts'
import { agentCliAutoUpdateOffer, localOffer } from './agent-cli-auto-update-offer'
import { consentWrite, readAgentCliConsent } from './agent-cli-consent'

type Settings = ReturnType<RuntimeStore['getSettings']>

async function offerOnceChosen(settings: Settings, agent: AgentCliUpdate['agent']) {
  const chosen: Settings = {
    ...settings,
    ...agentCliUpdateSettingsForMode('auto'),
    agentCliAutoUpdateDefault: undefined
  }
  if (agent === 'claude') {
    // Default-on Auto-update already installs most native Claude updates.
    return (await agentCliAutoUpdateOffer(settings)) ? undefined : agentCliAutoUpdateOffer(chosen)
  }
  if (agent !== 'codex' && agent !== 'opencode2') {
    return undefined
  }
  const offer = await localOffer(chosen, agent)
  return offer && (await offer.discover(() => true)) ? offer : undefined
}

async function automaticOnceChosen(settings: Settings, update: AgentCliUpdate): Promise<boolean> {
  const offer = update.runnable ? await offerOnceChosen(settings, update.agent) : undefined
  if (!offer) {
    return false
  }
  // A release that already failed here is not tried again.
  return canRecordAgentCliAttempt(await readAgentCliAutoUpdateAttempt(offer), {
    outcome: 'pending',
    highestTargetVersion: offer.targetVersion,
    attemptedAt: Date.now(),
    noticeShown: false
  })
}

export async function markAutomaticOnceChosen(
  owner: AgentCliConsentOwner,
  updates: AgentCliUpdate[]
): Promise<AgentCliUpdate[]> {
  try {
    if (consentWrite(owner.store)) {
      return updates
    }
    const { policy, effective, explicit, canAuto } = await readAgentCliConsent(owner)
    if (policy !== 'member' || effective !== 'auto' || explicit || !canAuto) {
      return updates
    }
    const settings = owner.store.getSettings()
    return await Promise.all(
      updates.map(async (update) =>
        (await automaticOnceChosen(settings, update).catch(() => false))
          ? { ...update, automaticOnceChosen: true as const }
          : update
      )
    )
  } catch {
    return updates
  }
}
