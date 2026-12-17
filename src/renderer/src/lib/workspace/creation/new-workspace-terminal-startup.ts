import { useAppStore } from '@/store/index'
import { pasteDraftToAgentPtyWhenReady } from '@/lib/agent-session/messaging/paste/agent-paste-draft'
import { sendFollowupPromptWhenAgentReady } from '@/lib/agent-session/messaging/paste/agent-followup-delivery'
import { showAutomationPromptNotSentToast } from '@/lib/agent-session/launch/background/agent-background-session-timeout-toast'
import type { AgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import {
  beginAgentStartupDeliveryAttempt,
  getAgentStartupTabPtyId,
  queuePendingAgentStartupDelivery,
  resolveAgentStartupTabId
} from '@/lib/agent-session/launch/startup/agent-startup-delayed-delivery'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export async function ensureAgentStartupInTerminal(args: {
  worktreeId: string
  primaryTabId?: string | null
  startup: AgentStartupPlan
}): Promise<void> {
  const { worktreeId, primaryTabId, startup } = args
  const draftPrompt = startup.draftPrompt ?? null
  if (startup.followupPrompt === null && draftPrompt === null) {
    return
  }
  const launchToken = ensureStartupLaunchToken(startup)

  // Activation creates tabs synchronously but PTYs asynchronously; wait for both before input.
  let tabId: string | null = null
  let ptyId: string | null = null
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 150))
    }
    const state = useAppStore.getState()
    tabId = resolveAgentStartupTabId(state, worktreeId, primaryTabId)
    if (!tabId) {
      continue
    }
    ptyId = getAgentStartupTabPtyId(state, tabId, launchToken)
    if (ptyId) {
      break
    }
  }
  if (!tabId || !ptyId) {
    if (tabId) {
      // Background tabs may stay unmounted beyond readiness budgets; bind delivery to the seed until reveal spawns its PTY.
      queuePendingAgentStartupDelivery({
        worktreeId,
        tabId,
        launchToken,
        startup,
        deliver: deliverAgentStartupToTerminal
      })
    }
    return
  }

  if (beginAgentStartupDeliveryAttempt({ worktreeId, tabId, launchToken })) {
    await deliverAgentStartupToTerminal(tabId, ptyId, startup)
  }
}

async function deliverAgentStartupToTerminal(
  _tabId: string,
  ptyId: string,
  startup: AgentStartupPlan
): Promise<void> {
  const draftPrompt = startup.draftPrompt ?? null
  // Legacy stdin-after-start agents need live typed/submitted prompts; wait for agent ownership before writing.
  if (startup.followupPrompt) {
    const delivered = await sendFollowupPromptWhenAgentReady({
      ptyId,
      agent: startup.agent,
      prompt: startup.followupPrompt
    })
    // Report dropped follow-ups so users know to open the workspace and paste manually.
    if (!delivered) {
      showAutomationPromptNotSentToast(startup.agent)
    }
  }

  // Share atomic unsubmitted bracketed paste with direct work-item launches.
  if (draftPrompt) {
    await pasteDraftToAgentPtyWhenReady({
      ptyId,
      content: draftPrompt,
      agent: startup.agent,
      // draftPrompt exists only without native-prefill delivery, so this paste is the first attempt.
      forcePaste: true,
      // Why: surface a dropped draft instead of silently losing it.
      onTimeout: () => showAutomationPromptNotSentToast(startup.agent)
    })
  }
}

function ensureStartupLaunchToken(startup: AgentStartupPlan): string {
  if (!startup.launchToken) {
    // Reuse the startup launch token for retries so they match the pane’s delivery registration.
    startup.launchToken = createBrowserUuid()
  }
  return startup.launchToken
}
