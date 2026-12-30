import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { serializeNativeChatAgentReferences } from '../pickers/native-chat-agent-reference-send'
import { mayHoldAgentReferences } from '../../../../../../shared/orchestration/mailbox/orchestration-agent-reference'
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import {
  useNativeChatViewGuard,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import {
  captureNativeChatStagedInput,
  forgetRemovedNativeChatStagedFiles,
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { currentDraftScope } from '@/store/native-chat/drafts/native-chat-launch-draft-source'
import { nativeChatNoticeFromError } from '../controls/native-chat-composer-notice'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { nativeChatTextWithAttachmentPaths } from '#shared/native-chat/attachments/native-chat-text-with-attachment-paths'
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
  isStructuredAgentSessionGoalSetCommand,
  isStructuredAgentSessionHostCommand
} from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import {
  structuredAgentSessionGoalObjective,
  structuredAgentSessionModePickDraft,
  structuredAgentSessionPickEntersGoalMode
} from '../../../../../../shared/agent-session/view/structured-agent-session-goal-mode'
import { agentSessionInteractionCommand } from '../../../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { promptHasInteractionModeSkill } from '../editor/native-chat-prompt-document'
import {
  NO_NATIVE_CHAT_PICKER_USE,
  type NativeChatPickerUseCapture,
  type NativeChatPickerUseRecording
} from '../pickers/native-chat-picker-use-recording'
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

async function submitHostThreadGoal(args: {
  draftScopeKey: string
  submitted: ReturnType<typeof readNativeChatComposerDraft>
  objective: string
  imageAttachments: readonly NativeChatComposerImageAttachment[]
  structuredTransport: NativeChatStructuredComposerTransport
  threadGoal: NonNullable<NativeChatStructuredComposerTransport['threadGoal']>
  hasStaged: boolean
  use: NativeChatPickerUseCapture
  setPendingGoal: (pending: boolean) => void
  setEntered: (entered: boolean) => void
  setCaret: (caret: number) => void
}): Promise<void> {
  const {
    draftScopeKey,
    submitted,
    objective,
    imageAttachments,
    structuredTransport,
    threadGoal,
    hasStaged,
    use,
    setPendingGoal,
    setEntered,
    setCaret
  } = args
  let accepted = false
  structuredTransport.onSubmitted?.()
  const isCurrent = structuredTransport.capturePresentation()
  const input = { text: objective, attachments: imageAttachments }
  const staged = hasStaged ? captureNativeChatStagedInput(draftScopeKey, input) : undefined
  setPendingGoal(true)
  try {
    const { text, attachments } = staged ? await staged.prepare(input, structuredTransport) : input
    const goalObjective = nativeChatTextWithAttachmentPaths(text, attachments, ' ').trim()
    if (goalObjective === '') {
      return
    }
    const outcome = await threadGoal.setObjective(goalObjective)
    accepted = outcome === 'accepted'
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
    forgetRemovedNativeChatStagedFiles(currentDraftScope(draftScopeKey))
    setEntered(false)
    if (isCurrent()) {
      structuredTransport.onError(null)
      setCaret(0)
    }
  } catch (error) {
    if (isCurrent()) {
      const notice = nativeChatNoticeFromError(
        error,
        agentSessionWriteNoticeText(['notDoneCommand'])
      )
      structuredTransport.onError(notice.text, { errorText: notice.errorText })
    }
  } finally {
    staged?.release()
    setPendingGoal(false)
    if (accepted) {
      use.record()
    } else {
      use.refuse()
    }
  }
}

/** Reuse goal entry for host controls and native commands, preserving each submission path. */
export function useNativeChatComposerSubmit(args: {
  structuredTransport?: NativeChatStructuredComposerTransport
  agent?: AgentType
  draftScopeKey: string
  useRecording: NativeChatPickerUseRecording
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
  /** An optional-prompt action still passes the shared paste and attachment admission. */
  submitEmpty?: () => void
  sendPty: () => void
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
  const { capturePick, captureTypedUse } = args.useRecording
  const held = args.held === true
  const { heldReason, preparingDrop } = args
  const { agent, orcaCommands, setCaret, setDraft, structuredTransport, submitEmpty, textareaRef } =
    args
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
        const use = capturePick(item)
        if (modePick && mode !== null) {
          if (!structuredTransport.optionsSurface.admits?.('interactionMode', mode)) {
            input?.focus()
            return
          }
          runSessionOptionSurfaceCall(
            mode,
            () => undefined,
            async () => {
              const set = structuredTransport.optionsSurface.setOption('interactionMode', mode)
              if (!(await set).refused) {
                use.record()
              }
            }
          )
        }
        setDraft(next.draft)
        if (input) {
          writeNativeChatComposerText(input, next.draft, next.caret)
        }
        setCaret(next.caret)
        if (!modePick) {
          setEntered(true)
          use.record()
        }
      },
    [
      agent,
      capturePick,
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

  const [, setPendingGoal, readPendingGoal] = useNativeChatViewGuard('goal-submit', false)
  // Native goals keep the ordinary sender's paste admission and clearing; host goals clear only an unchanged draft.
  const setGoal = useCallback(
    (intent?: NativeChatComposerSendIntent) => {
      const submitted = readNativeChatComposerDraft(draftScopeKey)
      // A host goal keeps its notes inline; a provider /goal is sent as a message, so its notes keep their own lines.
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
      if (
        !structuredTransport ||
        (objective === '' && (!threadGoal || imageAttachments.length === 0))
      ) {
        return
      }
      if (!threadGoal) {
        void sendStructured(`/goal ${objective}`, imageAttachments, intent).then((accepted) => {
          // Goal entry belongs to the draft, not the view: clear it even if the view was released meanwhile.
          if (accepted && readNativeChatComposerDraft(draftScopeKey).text === '') {
            setEntered(false)
          }
        })
        return
      }
      if (structuredTransport.sendBlockedReason !== undefined) {
        structuredTransport.onError(structuredTransport.sendBlockedReason)
        return
      }
      const hasStaged =
        hasNativeChatStagedFiles(draftScopeKey) ||
        (structuredTransport.runtimeEnvironmentId !== null &&
          hasRestoredNativeChatDraftPaths(draftScopeKey))
      if (structuredTransport.sessionPending && (imageAttachments.length > 0 || hasStaged)) {
        structuredTransport.onError(
          structuredTransport.sessionPendingNotice ??
            agentSessionWriteNoticeText(['notDoneCommand'])
        )
        return
      }
      if (readPendingGoal()) {
        return
      }
      void submitHostThreadGoal({
        draftScopeKey,
        submitted,
        objective,
        imageAttachments,
        structuredTransport,
        threadGoal,
        hasStaged,
        // Entering goal mode already counted `/goal`.
        use: active ? NO_NATIVE_CHAT_PICKER_USE : captureTypedUse(draft),
        setPendingGoal,
        setEntered,
        setCaret
      })
    },
    [
      active,
      captureTypedUse,
      draft,
      draftScopeKey,
      imageAttachments,
      readPendingGoal,
      sendStructured,
      setCaret,
      setEntered,
      setPendingGoal,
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
        captureTypedUse(draft).record()
        setDraft('')
        setCaret(0)
        setEntered(true)
      } else if (active || (threadGoal && isStructuredAgentSessionGoalSetCommand(draft))) {
        if (!disabled) {
          setGoal(intent)
        }
      } else if (!structuredTransport) {
        sendPty()
      } else if (!disabled && draft.trim() === '' && imageAttachments.length === 0) {
        submitEmpty?.()
      } else if (!disabled) {
        const use = captureTypedUse(draft)
        void (
          intent
            ? sendStructured(draft, imageAttachments, intent)
            : sendStructured(draft, imageAttachments)
        ).then((accepted) => (accepted ? use.record() : use.refuse()))
      }
    },
    [
      active,
      captureTypedUse,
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
