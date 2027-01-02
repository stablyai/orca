import { useAppStore } from '@/store/index'
import { pasteDraftToAgentPtyWhenReady } from '@/lib/agent-session/messaging/paste/agent-paste-draft'
import { sendFollowupPromptWhenAgentReady } from '@/lib/agent-session/messaging/paste/agent-followup-delivery'
import { showAutomationPromptNotSentToast } from '@/lib/agent-session/launch/background/agent-background-session-timeout-toast'
import { createPasteReadinessTimeoutNotice } from '@/lib/agent-session/launch/prompt/launch-agent-paste-timeout-notice'
import type { AgentStartupPlan } from '../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { LinkedWorkItemContext } from '@/lib/work-items/linked-work-item-context'
import {
  beginAgentStartupDeliveryAttempt,
  getAgentStartupTabPtyId,
  queuePendingAgentStartupDelivery,
  resolveAgentStartupTabId
} from '@/lib/agent-session/launch/startup/agent-startup-delayed-delivery'
import type { WorkspaceLinkedItem as FolderWorkspaceLinkedTask } from '../../../../../shared/worktree/types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export const CLIENT_PLATFORM: NodeJS.Platform = navigator.userAgent.includes('Windows')
  ? 'win32'
  : navigator.userAgent.includes('Mac')
    ? 'darwin'
    : 'linux'

export type LinkedWorkItemSummary = Omit<FolderWorkspaceLinkedTask, 'provider'> & {
  provider?: FolderWorkspaceLinkedTask['provider']
  linearWorkspaceId?: string
  linearOrganizationUrlKey?: string
  linearBranchName?: string
  linkedContext?: LinkedWorkItemContext
}

export function canUseIssueCommandForLinkedItemProvider(
  provider: FolderWorkspaceLinkedTask['provider'] | null
): boolean {
  return provider === 'github' || provider === 'gitlab'
}

/** Prefer artifact_url while retaining issue substitutions for unmigrated orca.yaml/.orca/issue-command templates. */
export function renderIssueCommandTemplate(
  template: string,
  vars: { issueNumber: number | null; artifactUrl: string | null }
): string {
  const { issueNumber, artifactUrl } = vars
  let rendered = template
  if (artifactUrl !== null) {
    rendered = rendered.replace(/\{\{artifact_url\}\}/g, artifactUrl)
  }
  if (issueNumber !== null) {
    rendered = rendered.replace(/\{\{issue\}\}/g, String(issueNumber))
  }
  return rendered
}

export function getWorkspaceSeedName(args: {
  explicitName: string
  linkedIssueNumber: number | null
  linkedPR: number | null
  linkedGitLabMR?: number | null
  /** Use repo-unique marine names when other sources yield none; literal workspace seeds collide. */
  fallbackName?: string
}): string {
  const { explicitName, linkedIssueNumber, linkedPR, linkedGitLabMR, fallbackName } = args
  if (explicitName.trim()) {
    return explicitName.trim()
  }
  if (linkedPR !== null) {
    return `pr-${linkedPR}`
  }
  if (linkedGitLabMR != null) {
    return `mr-${linkedGitLabMR}`
  }
  if (linkedIssueNumber !== null) {
    return `issue-${linkedIssueNumber}`
  }
  if (fallbackName && fallbackName.trim()) {
    return fallbackName.trim()
  }
  return 'workspace'
}

export async function ensureAgentStartupInTerminal(args: {
  worktreeId: string
  primaryTabId?: string | null
  startup: AgentStartupPlan
}): Promise<boolean> {
  const { worktreeId, primaryTabId, startup } = args
  const draftPrompt = startup.draftPrompt ?? null
  if (startup.followupPrompt === null && draftPrompt === null) {
    return true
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
      const pending = Promise.withResolvers<boolean>()
      queuePendingAgentStartupDelivery({
        resolve: pending.resolve,
        worktreeId,
        tabId,
        launchToken,
        startup,
        deliver: (tab, pty, plan) => deliverAgentStartupToTerminal(worktreeId, tab, pty, plan)
      })
      return pending.promise
    }
    return false
  }

  if (beginAgentStartupDeliveryAttempt({ worktreeId, tabId, launchToken })) {
    return deliverAgentStartupToTerminal(worktreeId, tabId, ptyId, startup)
  }
  return false
}

async function deliverAgentStartupToTerminal(
  worktreeId: string,
  tabId: string,
  ptyId: string,
  startup: AgentStartupPlan
): Promise<boolean> {
  const draftPrompt = startup.draftPrompt ?? null
  if (startup.agent === 'gajae-code') {
    const content = startup.followupPrompt ?? draftPrompt
    if (!content) {
      return true
    }
    const submit = startup.followupPrompt !== null
    const { onTimeout } = createPasteReadinessTimeoutNotice({
      worktreeId,
      tabId,
      agent: startup.agent,
      submitted: submit,
      droppedText: content
    })
    return pasteDraftToAgentPtyWhenReady({
      ptyId,
      tabId,
      content,
      agent: startup.agent,
      submit,
      onTimeout
    })
  }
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
      return false
    }
  }

  // Share atomic unsubmitted bracketed paste with direct work-item launches.
  if (draftPrompt) {
    return pasteDraftToAgentPtyWhenReady({
      ptyId,
      content: draftPrompt,
      agent: startup.agent,
      // draftPrompt exists only without native-prefill delivery, so this paste is the first attempt.
      forcePaste: true,
      // Why: surface a dropped draft instead of silently losing it.
      onTimeout: () => showAutomationPromptNotSentToast(startup.agent)
    })
  }
  return true
}

function ensureStartupLaunchToken(startup: AgentStartupPlan): string {
  if (!startup.launchToken) {
    // Reuse the startup launch token for retries so they match the pane’s delivery registration.
    startup.launchToken = createBrowserUuid()
  }
  return startup.launchToken
}
