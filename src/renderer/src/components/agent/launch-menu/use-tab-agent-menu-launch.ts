import { useCallback } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  agentPickerFreshLaunchInputs,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { LaunchSource } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { NewTabAgentMenuRow } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { agentPickerChatModel } from '#shared/agent-launch/picker/agent-launch-picker-effective-choices'
import { rememberNewChatPick } from '@/lib/agent-session/options/native-chat-session-option-settings-write'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { withShownTerminalEffort } from '@/components/agent/launch-setup/agent-picker-shown-effort'
import { captureNativeChatComposerFocusIntent } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import {
  agentLaunchPromptOwnership,
  newAgentPromptOutcome
} from '@/lib/agent-session/launch/prompt/new-agent-prompt-outcome'
import { activeAgentNotesSendFailureMessage } from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'
import { getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { translate } from '@/i18n/i18n'
import { readAgentMenuTerminalPending } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import {
  startsMemberSideChat,
  botChatDefaults,
  botOfHome
} from '../../terminal/keyboard-shortcuts/agent-tab-shortcut-launch'
import { findLonePaneSourceGroupId } from '@/store/slices/tabs/lone-pane-split-source'

export type QuickLaunchAgentMenuItemsProps = {
  worktreeId: string
  groupId: string
  /** Reuse the tab bar’s focus handoff after creating a terminal tab. */
  onFocusTerminal: (tabId: string) => void
  /** Forward the initial prompt; delivery policy determines submission versus a user-confirmed draft. */
  prompt?: string
  /** Use non-default modes for generated context that must not become shell syntax. */
  promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  /** Default launch telemetry to tab_bar_quick_launch. */
  launchSource?: LaunchSource
  sendingReviewNotes?: boolean
  canSendPrompt?: () => boolean
  /** Called after a prompt is queued into the agent, or immediately for argv prompt launches. */
  onPromptDelivered?: () => void
  onPromptDeliveryUnconfirmed?: () => void
  /** Given the launch's own delivery result while the prompt is still on its way. */
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
  /** Nothing to send: e.g. every note is already on its way, so no agent is started. */
  disabled?: boolean
}

export function getCatalogEntry(agent: string): { id: string; label: string } | null {
  const builtIn = getAgentCatalog().find((a) => a.id === agent)
  if (builtIn) {
    return builtIn
  }
  const label = getAgentLabel(agent)
  return { id: agent, label }
}

export function useTabAgentMenuLaunch({
  worktreeId,
  groupId,
  onFocusTerminal,
  prompt,
  promptDelivery,
  launchSource,
  sendingReviewNotes,
  canSendPrompt,
  onPromptDelivered,
  onPromptDeliveryUnconfirmed,
  onPromptHandedOff,
  disabled,
  onFocusHostTerminal,
  onFocusChat
}: QuickLaunchAgentMenuItemsProps & {
  onFocusHostTerminal?: () => void
  /** A New Chat opened at once: its composer takes the focus the menu gives back. */
  onFocusChat?: (tabId: string) => void
}) {
  const runLaunch = useCallback(
    (row: NewTabAgentMenuRow, draft?: AgentPickerDraft, pickerEntry?: AgentPickerEntry) => {
      if (
        disabled ||
        row.kind === 'chat-unavailable' ||
        (row.kind !== 'chat' &&
          readAgentMenuTerminalPending(useAppStore.getState(), readRuntimeStatuses(), {
            worktreeId
          }))
      ) {
        return false
      }
      if (canSendPrompt && !canSendPrompt()) {
        return false
      }
      if (sendingReviewNotes && row.kind === 'terminal' && row.custom) {
        toast.error(
          translate('auto.store.slices.ui.53883b7bc3', "Couldn't send to {{value0}}", {
            value0: row.displayName || row.agent
          }),
          {
            id: 'custom-cli-review-notes',
            description: translate(
              'components.agentNotes.customCliUnavailable',
              'Your notes are still editable. Choose a built-in agent if available.'
            )
          }
        )
        return false
      }
      const { agent } = row
      if (prompt === undefined && !draft?.prompt && startsMemberSideChat(worktreeId, agent)) {
        return true
      }
      const entry = getCatalogEntry(agent)
      const label = entry?.label ?? agent
      const chosen =
        draft &&
        agentPickerFreshLaunchInputs(
          pickerEntry ? withShownTerminalEffort(pickerEntry, draft) : draft,
          {
            surface: row.kind === 'chat' ? 'chat' : 'terminal',
            executionHostId: row.executionHostId
          },
          pickerEntry
        )
      const requestId = createNonSecureContextUuid()
      if (chosen && row.kind === 'chat' && !botOfHome(worktreeId)) {
        rememberNewChatPick(
          { agent, route: 'structured-native-chat', executionHostId: row.executionHostId },
          chosen,
          agentPickerChatModel(draft, pickerEntry)
        )
      }
      const result = launchAgentInNewTabWithOutcome({
        requestId,
        focusIntent: captureNativeChatComposerFocusIntent(),
        ...(row.kind === 'chat' || row.kind === 'cli' || (row.kind === 'terminal' && row.custom)
          ? {
              requestedSurface: row.kind === 'chat' ? ('chat' as const) : ('terminal' as const),
              selectedExecutionHostId: row.executionHostId
            }
          : {}),
        agent,
        ...(chosen
          ? chosen
          : // Like the New Agent shortcut, a bot home's chat starts on the bot's saved choices.
            { chatSessionOptions: botChatDefaults(worktreeId, agent) }),
        worktreeId,
        groupId,
        // Why: once split, a panel's own + launches in that panel; a lone pane's + still opens beside it.
        placementFixed:
          findLonePaneSourceGroupId(useAppStore.getState(), worktreeId, groupId) === null,
        // A caller's prompt (notes) owns the launch; otherwise the picker panel's typed one.
        ...(prompt !== undefined ? { prompt } : draft?.prompt ? { prompt: draft.prompt } : {}),
        ...(promptDelivery !== undefined ? { promptDelivery } : {}),
        ...(launchSource !== undefined ? { launchSource } : {}),
        ...(onPromptDelivered !== undefined ? { onPromptDelivered } : {}),
        ...(onPromptDeliveryUnconfirmed ? { onPromptDeliveryUnconfirmed } : {}),
        // Notes keep their text until it goes out, so the new chat's composer never gets a copy.
        ...(onPromptHandedOff ? { promptKeptByCaller: true as const } : {})
      })
      if (!result || 'refused' in result) {
        return false
      }
      if (onPromptHandedOff && result.promptDeliveryResult) {
        const outcome = newAgentPromptOutcome({ delivery: result.promptDeliveryResult })
        onPromptHandedOff(outcome)
        // The notes keep the text, so they say once why it did not go, as a send to a chat does.
        void outcome.then(({ failure }) => {
          if (failure) {
            toast.error(
              translate('auto.store.slices.ui.53883b7bc3', "Couldn't send to {{value0}}", {
                value0: label
              }),
              {
                description: activeAgentNotesSendFailureMessage(failure.status, {
                  explicitTarget: true,
                  code: failure.code
                })
              }
            )
          }
        })
      }
      if (result.surface.kind === 'local-chat') {
        onFocusChat?.(result.surface.tabId)
      } else if (result.surface.kind !== 'local-terminal') {
        onFocusHostTerminal?.()
      } else {
        onFocusTerminal(result.surface.tabId)
      }
      // A setup submission waits for actual prompt ownership, not just surface dispatch.
      return !draft?.prompt || agentLaunchPromptOwnership(result.promptDeliveryResult)
    },
    [
      worktreeId,
      groupId,
      onFocusTerminal,
      prompt,
      promptDelivery,
      launchSource,
      sendingReviewNotes,
      canSendPrompt,
      onPromptDelivered,
      onPromptDeliveryUnconfirmed,
      onPromptHandedOff,
      disabled,
      onFocusHostTerminal,
      onFocusChat
    ]
  )

  return runLaunch
}
