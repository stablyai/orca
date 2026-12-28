import { useDeliverNativeChatHeldSends } from '../../session/status/native-chat-held-sends'
import { holdNativeChatComposerDraft } from './native-chat-composer-held-draft'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { serializeNativeChatAgentReferences } from '../pickers/native-chat-agent-reference-send'
import { mayHoldAgentReferences } from '../../../../../../shared/orchestration/mailbox/orchestration-agent-reference'
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import { useNativeChatViewState } from '../../pane/ownership/native-chat-view-memory'
import { translate } from '@/i18n/i18n'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatComposerSendIntent } from './native-chat-composer-send-intent'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import type { NativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'
import { nativeChatImagesHoldSend } from '../../attachments/chips/native-chat-image-reattach'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  isBareStructuredAgentSessionGoalCommand,
  isStructuredAgentSessionHostCommand
} from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import {
  structuredAgentSessionGoalObjective,
  structuredAgentSessionModePickDraft,
  structuredAgentSessionPickEntersGoalMode
} from '../../../../../../shared/agent-session/view/structured-agent-session-goal-mode'
import { agentSessionInteractionCommand } from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { promptHasInteractionModeSkill } from '../editor/native-chat-prompt-document'
import type { NativeChatResumeCommand } from '../pickers/use-native-chat-resume-command'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import {
  writeNativeChatComposerText,
  type NativeChatComposerInput
} from '../editor/native-chat-composer-input'

import {
  admitNativeChatPastedText,
  resolveNativeChatPastedText
} from '../../paste/native-chat-composer-pasted-text-references'

export type NativeChatComposerGoalMode = {
  /** True while the draft is an objective rather than a message. */
  active: boolean
  exit: () => void
  /** Mode commands apply immediately instead of becoming draft text. */
  interceptPick: <TItem extends NativeChatPickerItem>(
    pick: (item: TItem) => void
  ) => (item: TItem) => void
}

/** Reuse goal entry for host controls and native commands, preserving each submission path. */
export function useNativeChatComposerSubmit(args: {
  structuredTransport?: NativeChatStructuredComposerTransport
  agent?: AgentType
  draftScopeKey: string
  draft: string
  caret: number
  textareaRef: RefObject<NativeChatComposerInput | null>
  imageAttachments: readonly NativeChatComposerImageAttachment[]
  disabled: boolean
  preparingDrop: boolean
  /** The draft names a bot chat that can't take it (or isn't checked yet): Enter keeps it. */
  held?: boolean
  /** Reason shown on Enter when a picked bot chat holds Send. */
  heldReason?: string
  /** The chat's agent is gone: a send is kept for it, not typed into the shell. */
  agentGone?: boolean
  /** An optional-prompt action still passes the shared paste and attachment admission. */
  submitEmpty?: () => void
  sendPty: (retry?: { text: string; imagePaths?: string[] }) => boolean
  sendStructured: NativeChatStructuredComposerSend
  /** Commands Orca owns, like `/resume`; `consume` true means the draft never reaches the agent. */
  orcaCommands?: Pick<NativeChatResumeCommand, 'consume' | 'matchesDraft'>
  setDraft: (value: string) => void
  setCaret: (caret: number) => void
}): {
  send: (intent?: NativeChatComposerSendIntent) => void
  goalMode: NativeChatComposerGoalMode
  messageDelivery: boolean
  orcaCommand: boolean
} {
  const { caret, disabled, draft, draftScopeKey, imageAttachments, sendPty, sendStructured } = args
  const held = args.held === true
  const { heldReason, preparingDrop, agentGone = false } = args
  const { agent, orcaCommands, setCaret, setDraft, structuredTransport, submitEmpty, textareaRef } =
    args
  // Messages kept while the agent was gone go once it is back.
  useDeliverNativeChatHeldSends(draftScopeKey, agentGone || disabled, sendPty)
  const reportedMentionHold = useRef(false)
  useEffect(() => {
    if (!held && reportedMentionHold.current) {
      reportedMentionHold.current = false
      structuredTransport?.onError(null, { refusedWhile: 'mentionHold' })
    }
  }, [held, structuredTransport])
  const threadGoal = structuredTransport?.threadGoal
  // Goal entry is part of the draft: it survives the chat view being released.
  const [entered, setEntered] = useNativeChatViewState(`goal-entry:${draftScopeKey}`, false)
  const active = entered && structuredTransport !== undefined

  const interceptPick = useCallback(
    <TItem extends NativeChatPickerItem>(pick: (item: TItem) => void) =>
      (item: TItem) => {
        const mode =
          item.kind === 'command' && item.orcaOwned
            ? agentSessionInteractionCommand(agent ?? '', item.token)
            : null
        const modePick =
          mode !== null &&
          structuredTransport?.optionSnapshot.some((entry) => entry.id === 'interactionMode')
        if (
          !structuredTransport ||
          (!modePick && !structuredAgentSessionPickEntersGoalMode(item, threadGoal !== undefined))
        ) {
          pick(item)
          return
        }
        const input = textareaRef.current
        const next = structuredAgentSessionModePickDraft(
          input?.value ?? draft,
          input?.selectionStart ?? caret,
          item
        )
        if (!next) {
          return
        }
        if (modePick && mode !== null) {
          if (!structuredTransport.optionsSurface.admits?.('interactionMode', mode)) {
            input?.focus()
            return
          }
          runSessionOptionSurfaceCall(
            mode,
            () => undefined,
            () => structuredTransport.optionsSurface.setOption('interactionMode', mode)
          )
        }
        setDraft(next.draft)
        if (input) {
          writeNativeChatComposerText(input, next.draft, next.caret)
        }
        setCaret(next.caret)
        if (!modePick) {
          setEntered(true)
        }
      },
    [
      agent,
      caret,
      draft,
      setCaret,
      setDraft,
      setEntered,
      structuredTransport,
      textareaRef,
      threadGoal
    ]
  )

  // Native goals keep the ordinary sender's paste admission and clearing; host goals clear only an unchanged draft.
  const setGoal = useCallback(
    (intent?: NativeChatComposerSendIntent) => {
      const submitted = readNativeChatComposerDraft(draftScopeKey)
      // A host goal is one line; a provider /goal is sent as a message, so its notes keep their own lines.
      const objective = structuredAgentSessionGoalObjective(
        threadGoal || mayHoldAgentReferences(draft)
          ? serializeNativeChatAgentReferences(
              draft,
              submitted.document,
              submitted.pastedTextFiles,
              threadGoal ? 'goal' : 'message'
            )
          : draft
      )
      if (!structuredTransport || objective === '') {
        return
      }
      if (imageAttachments.length > 0) {
        structuredTransport.onError(
          translate(
            'components.native-chat.goal.attachmentsUnsupported',
            'Remove attachments before setting a goal.'
          )
        )
        return
      }
      if (!threadGoal) {
        void sendStructured(`/goal ${objective}`, [], intent).then((accepted) => {
          // Goal entry belongs to the draft, not the view: clear it even if the view was released meanwhile.
          if (accepted && readNativeChatComposerDraft(draftScopeKey).text === '') {
            setEntered(false)
          }
        })
        return
      }
      structuredTransport.onSubmitted?.()
      const isCurrent = structuredTransport.capturePresentation()
      void threadGoal.setObjective(objective).then((outcome) => {
        // Goals stay off until the agent's config changes, so the kept draft goes out as a message next.
        if (outcome === 'goalsDisabled') {
          setEntered(false)
        }
        if (outcome !== 'accepted') {
          return
        }
        if (!clearNativeChatComposerDraftIfUnchanged(draftScopeKey, submitted)) {
          return
        }
        setEntered(false)
        if (isCurrent()) {
          structuredTransport.onError(null)
          setCaret(0)
        }
      })
    },
    [
      draft,
      draftScopeKey,
      imageAttachments.length,
      sendStructured,
      setCaret,
      setEntered,
      structuredTransport,
      threadGoal
    ]
  )

  const send = useCallback(
    (intent?: NativeChatComposerSendIntent) => {
      // Even /btw must see the pending chips before deciding whether the draft is text-only.
      if (preparingDrop || orcaCommands?.consume(draft)) {
        return
      }
      if (held) {
        if (heldReason) {
          reportedMentionHold.current = true
          structuredTransport?.onError(heldReason, { refusedWhile: 'mentionHold' })
        }
        return
      }
      if (
        structuredTransport &&
        !admitNativeChatPastedText(draftScopeKey, draft, structuredTransport.onError)
      ) {
        return
      }
      if (nativeChatImagesHoldSend(imageAttachments)) {
        return
      }
      if (threadGoal && structuredTransport && isBareStructuredAgentSessionGoalCommand(draft)) {
        // Bare /goal always enters goal mode; even there it must not become an objective.
        setDraft('')
        setCaret(0)
        setEntered(true)
      } else if (active) {
        if (!disabled) {
          setGoal(intent)
        }
      } else if (!structuredTransport && agentGone) {
        if (holdNativeChatComposerDraft(draftScopeKey, draft, imageAttachments.length, agent)) {
          setDraft('')
          setCaret(0)
        }
      } else if (!structuredTransport) {
        sendPty()
      } else if (!disabled && draft.trim() === '' && imageAttachments.length === 0) {
        submitEmpty?.()
      } else if (!disabled) {
        if (intent) {
          sendStructured(draft, imageAttachments, intent)
        } else {
          sendStructured(draft, imageAttachments)
        }
      }
    },
    [
      active,
      agent,
      agentGone,
      submitEmpty,
      orcaCommands,
      disabled,
      draft,
      draftScopeKey,
      held,
      heldReason,
      imageAttachments,
      preparingDrop,
      sendPty,
      sendStructured,
      setCaret,
      setDraft,
      setEntered,
      setGoal,
      structuredTransport,
      threadGoal
    ]
  )

  const exit = useCallback(() => setEntered(false), [setEntered])
  const goalMode = useMemo(() => ({ active, exit, interceptPick }), [active, exit, interceptPick])
  const commandText = structuredTransport
    ? resolveNativeChatPastedText(draftScopeKey, draft)
    : draft
  const orcaCommand = orcaCommands?.matchesDraft(draft) === true
  const messageDelivery =
    !(active && threadGoal !== undefined) &&
    !orcaCommand &&
    !(
      structuredTransport &&
      !promptHasInteractionModeSkill(
        args.agent ?? '',
        commandText,
        readNativeChatComposerDraft(draftScopeKey).document
      ) &&
      isStructuredAgentSessionHostCommand(
        commandText,
        threadGoal !== undefined,
        args.agent,
        structuredTransport.optionSnapshot,
        structuredTransport.mcpPanel !== undefined,
        structuredTransport
      )
    )
  return { send, goalMode, messageDelivery, orcaCommand }
}
