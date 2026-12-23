import type { AgentPasteReceipt } from '@/lib/agent-session/messaging/paste/agent-paste-draft'
import { webTerminalMirroredTabId } from '../placement/web-session-terminal-placement'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  deliverLaunchPromptToAgentTab,
  seedNativeChatLaunchDraftForAgentTab
} from '../../../lib/agent-session/launch/prompt/agent-launch-prompt-delivery'
import type { CreatedWebRuntimeSessionTerminal, HandoffReceipt } from './terminal-create-contracts'

/** Deliver only after the selected create route has settled its startup recipe. */
export async function deliverCreatedWebRuntimeAgentSessionPrompt(
  created: CreatedWebRuntimeSessionTerminal,
  args: {
    agent: TuiAgent
    rendererTabId?: string
    beforePaste?: () => boolean
    handoffReceipt?: HandoffReceipt
    pasteReceipt?: AgentPasteReceipt
    onUnconfirmedDelivery?: () => void
    launchPty?: Promise<string | null>
    promptAfterReady?: string
    submitPrompt?: boolean
    forcePromptPaste?: boolean
    launchDraft?: string
  }
): Promise<boolean> {
  if (created.outcome.status === 'failed') {
    return false
  }
  const receipt = args.handoffReceipt
  // Recovered tabs can outlive the original PTY. Only a native prefill travelled with the create.
  if (receipt && !receipt.launchPtyId) {
    receipt.contextNotSent = args.promptAfterReady !== undefined
    return !receipt.contextNotSent
  }
  const tabId =
    args.rendererTabId ??
    (created.hostTabId ? webTerminalMirroredTabId(created.hostTabId) : undefined)
  if (args.promptAfterReady !== undefined) {
    if (!tabId) {
      return false
    }
    return await deliverLaunchPromptToAgentTab({
      tabId,
      content: args.promptAfterReady,
      agent: args.agent,
      submit: args.submitPrompt === true,
      forcePaste: args.forcePromptPaste === true,
      beforePaste: args.beforePaste,
      pasteReceipt: args.pasteReceipt,
      onUnconfirmedDelivery: args.onUnconfirmedDelivery,
      launchPty: receipt?.launchPtyId ? Promise.resolve(receipt.launchPtyId) : args.launchPty
    }).catch(() => false)
  }
  if (args.launchDraft !== undefined && tabId) {
    seedNativeChatLaunchDraftForAgentTab({
      tabId,
      agent: args.agent,
      text: args.launchDraft
    })
  }
  return true
}
