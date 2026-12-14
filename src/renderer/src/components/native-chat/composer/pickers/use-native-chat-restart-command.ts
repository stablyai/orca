// Orca's `/restart`: stop this chat's idle agent so the next message starts the installed program
// with the files it reads at launch, continuing the same conversation. Busy chats keep their agent.

import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  isNativeChatRestartDraft,
  withNativeChatRestartCommands
} from '../../../../../../shared/native-chat/input/commands/native-chat-restart-command'
import type { SlashCommandSuggestion } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { NativeChatPickerState } from './use-native-chat-picker-state'

type RestartOutcome = 'stopped' | 'busy' | 'not-running'

/** Orca's `/restart` row, worded for the composer menu. */
export function withNativeChatRestartRows(
  commands: readonly SlashCommandSuggestion[]
): SlashCommandSuggestion[] {
  return withNativeChatRestartCommands(
    commands,
    translate(
      'components.native-chat.restartCommand.description',
      'Restart the agent and continue this conversation'
    )
  )
}

export type NativeChatRestartCommand = {
  matchesDraft: (draft: string) => boolean
  /** Sends `/restart` to the host instead of the agent; false means the draft is not Orca's. */
  consume: (draft: string) => boolean
}

function restartNotice(outcome: RestartOutcome): string {
  if (outcome === 'busy') {
    return translate(
      'components.native-chat.restartCommand.busy',
      'Nothing was restarted: this chat still has work open. Try again when it finishes.'
    )
  }
  if (outcome === 'not-running') {
    return translate(
      'components.native-chat.restartCommand.notRunning',
      'The agent is not running. Your next message starts it with your current settings.'
    )
  }
  return translate(
    'components.native-chat.restartCommand.restarted',
    'Restarted. Your next message starts the agent with your current settings and continues this conversation.'
  )
}

/** A structured chat replaces the agent's own `/restart`, which it refuses under the agent SDK. */
export function useNativeChatRestartCommand(args: {
  structuredTransport:
    | Pick<
        NativeChatStructuredComposerTransport,
        'sessionId' | 'runtimeEnvironmentId' | 'capturePresentation'
      >
    | undefined
  /** A picked skill still reaches the agent, even when named restart. */
  picker: Pick<NativeChatPickerState, 'isPickedSkill'>
  editor: { setCaret: (caret: number) => void }
  /** False while composing a launch or editing a queued message: nothing is running to restart. */
  liveChat: boolean
}): NativeChatRestartCommand {
  const { structuredTransport, liveChat } = args
  const { isPickedSkill } = args.picker
  const { setCaret } = args.editor
  const matchesDraft = useCallback(
    (draft: string) =>
      liveChat &&
      structuredTransport !== undefined &&
      !isPickedSkill(draft) &&
      isNativeChatRestartDraft(draft),
    [isPickedSkill, liveChat, structuredTransport]
  )
  const consume = useCallback(
    (draft: string): boolean => {
      if (!structuredTransport || !matchesDraft(draft)) {
        return false
      }
      const { sessionId, runtimeEnvironmentId, capturePresentation } = structuredTransport
      const draftScopeKey = structuredAgentSessionDraftScopeKey(sessionId)
      const submitted = readNativeChatComposerDraft(draftScopeKey)
      const isCurrent = capturePresentation()
      void callStructuredAgentSession<{ outcome: RestartOutcome }>(
        runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
        'agentSession.restartChatAgent',
        { sessionId }
      )
        .then(({ outcome }) => {
          if (isCurrent()) {
            toast(restartNotice(outcome))
          }
        })
        .catch((error: unknown) => {
          console.warn('[native-chat] /restart failed:', error)
          if (isCurrent()) {
            toast.error(
              translate(
                'components.native-chat.restartCommand.failed',
                'Could not restart the agent. Try again in a moment.'
              )
            )
          }
        })
        .finally(() => {
          if (
            clearNativeChatComposerDraftIfUnchanged(draftScopeKey, submitted, {
              keepImages: true
            }) &&
            isCurrent()
          ) {
            setCaret(0)
          }
        })
      return true
    },
    [matchesDraft, setCaret, structuredTransport]
  )
  return { matchesDraft, consume }
}
