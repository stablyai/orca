import { toast, type ExternalToast } from 'sonner'
import { useAppStore } from '@/store/index'
import { workspacePublishingHosts } from '@/store/slices/worktrees/teardown/purge/host-twin-purge-scopes'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { track } from '@/diagnostics/telemetry/telemetry'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import { translate } from '@/i18n/i18n'
import { copyAgentLaunchPrompt } from './copy-agent-launch-prompt'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

/** Report otherwise-silent lost launch text; wasNotified lets deferred callers suppress duplicate toasts. */
export function createPasteReadinessTimeoutNotice(args: {
  worktreeId: string
  tabId: string
  agent: TuiAgent
  submitted: boolean
  /** Text the user typed that only lives here; the toast offers it back instead of losing it. */
  droppedText?: string
}): {
  onTimeout: () => void
  onAgentExited: (prompt: string) => void
  wasNotified: () => boolean
} {
  let notified = false
  const keepFor = args.submitted ? args.worktreeId : undefined
  const notice = args.droppedText ? droppedTextNotice(args.droppedText, keepFor) : undefined
  return {
    wasNotified: () => notified,
    // Why: no worktree-switch suppression; the toast's Copy action holds the only copy of the prompt.
    onAgentExited: (prompt) => {
      notifyAgentExitedBeforeLaunchPrompt(args.agent, notice ?? droppedTextNotice(prompt))
      notified = true
    },
    onTimeout: () => {
      const state = useAppStore.getState()
      const currentTab = (state.tabsByWorktree[args.worktreeId] ?? []).find(
        (tab) => tab.id === args.tabId
      )
      if (currentTab?.ptyId === null) {
        // Why: PTY never spawned = genuine launch failure; stay silent so the caller emits the sole notice.
        return
      }
      if (!currentTab || (state.activeWorktreeId !== args.worktreeId && !args.droppedText)) {
        // Why: user cancelled (closed tab / switched worktrees); mark notified so the deferred caller suppresses its toast too.
        notified = true
        return
      }
      toast.message(
        translate(
          'auto.lib.launch.agent.in.new.tab.a5a1f7033f',
          "Your {{value0}} wasn't sent — check the terminal before pasting it again.",
          { value0: args.submitted ? 'prompt' : 'notes' }
        ),
        notice
      )
      notified = true
      track('agent_error', {
        error_class: 'paste_readiness_timeout',
        agent_kind: tuiAgentToAgentKind(args.agent)
      })
    }
  }
}

/** A shell replaced the agent before its launch prompt was sent; the toast offers the prompt back. */
export function notifyAgentExitedBeforeLaunchPrompt(agent: TuiAgent, notice: ExternalToast): void {
  toast.message(
    translate(
      'auto.lib.launch.agent.in.new.tab.agentExited',
      'The agent exited before your prompt was sent.'
    ),
    notice
  )
  track('agent_error', {
    error_class: 'paste_agent_exited',
    agent_kind: tuiAgentToAgentKind(agent)
  })
}

/** With `keepFor`, made at launch: stays until copied or closed, naming the workspace unless two hosts share its id. */
export function droppedTextNotice(text: string, keepFor?: string): ExternalToast {
  const id = createNonSecureContextUuid()
  const state = useAppStore.getState()
  const named = keepFor && workspacePublishingHosts(state, keepFor).length < 2
  return {
    id,
    duration: keepFor ? Infinity : undefined,
    description: named ? state.getKnownWorktreeById(keepFor)?.displayName : undefined,
    action: {
      label: translate('menu.copy', 'Copy'),
      onClick: async (event) => {
        if (keepFor) {
          event.preventDefault()
        }
        if (await copyAgentLaunchPrompt(text)) {
          toast.dismiss(id)
        }
      }
    }
  }
}
