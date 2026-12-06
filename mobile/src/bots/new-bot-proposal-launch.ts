import type { BotAgent } from '../../../src/shared/bot-types'
import type { BotLaunch } from '../../../src/shared/bots/bot-launch'
import { botProposalLaunchLabels, type BotProposal } from '../../../src/shared/bots/bot-proposal'
import type { NativeChatSessionOptionSay } from '../../../src/shared/native-chat/input/session-options/native-chat-session-option-labels'

/** Drops any proposed launch (model/effort) from a mobile New bot proposal state. */
export function clearProposalLaunch<T extends { value: BotProposal }>(
  proposal: T | null
): T | null {
  if (!proposal?.value.launch) {
    return proposal
  }
  const { launch: _dropped, ...rest } = proposal.value
  return { ...proposal, value: rest }
}

/** Updates proposal state when the user picks `nextAgent`: switching away clears proposed launch
 *  immediately so switching back to the original agent cannot resurrect stale settings. */
export function proposalAfterAgentPick<T extends { value: BotProposal }>(
  proposal: T | null,
  currentAgent: BotAgent,
  nextAgent: BotAgent
): T | null {
  return nextAgent === currentAgent ? proposal : clearProposalLaunch(proposal)
}

/** Proposed launch that still applies to the currently selected agent, or undefined otherwise. */
export function activeProposalLaunch(
  proposal: BotProposal | undefined,
  agent: BotAgent,
  seedAgent: BotAgent | undefined
): BotLaunch | undefined {
  if (!proposal?.launch) {
    return undefined
  }
  const launchAgent = proposal.agent ?? seedAgent
  return launchAgent === agent ? proposal.launch : undefined
}

export type NewBotPicking = 'template' | 'computer' | 'agent' | 'launch' | null

/** Drops the launch picker when no proposed launch applies (e.g. after an async agent fallback),
 *  so the form drawer cannot stay hidden behind an unmounted launch sheet. */
export function resolveNewBotPicking(
  picking: NewBotPicking,
  hasLaunchValue: boolean
): NewBotPicking {
  return picking === 'launch' && !hasLaunchValue ? null : picking
}

/** Display value for the Model row in MobileNewBotSheet (e.g. "Sonnet · High"). */
export function formatProposalLaunchValue(
  launch: BotLaunch | undefined,
  agent: BotAgent,
  sayOption: NativeChatSessionOptionSay
): string | null {
  const labels = botProposalLaunchLabels(launch, agent, sayOption)
  if (!labels) {
    return null
  }
  return labels.effort ? `${labels.model} · ${labels.effort}` : labels.model
}
