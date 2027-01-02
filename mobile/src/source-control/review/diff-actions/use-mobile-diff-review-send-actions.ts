import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import { formatDiffComments } from '#shared/file-review/diff-comments-format'
import { TERMINAL_AGENT_STATUS_NO_RETRY_RUNTIME_CAPABILITY } from '#shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { clearSentMobileDiffComments } from '../review-notes/mobile-diff-comment-edit'
import { formatDiffCommentsForTyping } from '../review-notes/mobile-diff-comments'
import {
  reviewTerminalAwaitsAnswer,
  reviewNotesTargetsRead,
  sendReviewChatMessage,
  sendReviewTerminalText
} from '../terminal-delivery/mobile-review-terminal-operations'
import type { MobileReviewNotesTarget } from '../terminal-delivery/review-terminal-reply-schema'
import { launchAgentWithPrompt } from '../agent-launch/pr-ai-triage-launch'
import { useReviewNotesInFlight } from './use-review-notes-in-flight'
import { useMarkReviewNotesSent } from './use-mark-review-notes-sent'
import { diffReviewLaunchFeedback } from './diff-review-launch-feedback'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import { interpretOrThrowRefusalMessage } from '../../../transport/rpc/rpc-refusal-message'
import { healMobileNativeChatStaleInput } from '../../../session/native-chat/composer/delivery/mobile-native-chat-stale-input'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'
import type { ReviewSheetIntents } from './mobile-diff-review-sheets'
import { offlineRefusal } from '../../../query/offline-refusal'

const NO_NOTES: readonly DiffComment[] = []

type SendActionsInput = {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  worktreeId: string
  screenState: ReviewScreenState
  setActionError: Dispatch<SetStateAction<string | null>>
  sheets: Pick<
    ReviewSheetIntents,
    'openSheet' | 'openSheetWhenIdle' | 'closeSheet' | 'updateSendSheet'
  >
  saveReviewNotes: (comments: DiffComment[]) => Promise<unknown>
}

export function useMobileDiffReviewSendActions(input: SendActionsInput) {
  // The review's computer: one too old to start an agent from a phone says so as the shared line.
  const hostUpdateLine = useHostUpdateToast().message
  // Use the clipboard seam: iOS custom-scheme pages lack the secure context their own clipboard needs.
  const clipboard = useClipboardWriter()
  const {
    client,
    connState,
    hostCapabilities,
    worktreeId,
    screenState,
    setActionError,
    sheets,
    saveReviewNotes
  } = input
  const { openSheet, openSheetWhenIdle, closeSheet, updateSendSheet } = sheets

  // Copies these notes, or every note when none are named.
  const copyNotes = useCallback(
    async (only?: readonly DiffComment[]) => {
      const comments = only ?? (screenState.kind === 'ready' ? screenState.comments : NO_NOTES)
      if (comments.length === 0) {
        return
      }
      // Contain clipboard refusal because copyNotes is fire-and-forget; never leave copied as the last feedback.
      try {
        await clipboard.writeText(formatDiffComments(comments))
      } catch (err) {
        triggerError()
        setActionError(
          err instanceof Error
            ? err.message
            : translate(
                'session.useDiffReviewSendActions.copyFailed',
                'Unable to copy the review notes'
              )
        )
        return
      }
      setActionError(
        translate('session.useDiffReviewSendActions.notesCopied', 'Review notes copied')
      )
    },
    [clipboard, screenState, setActionError]
  )

  const clearSentNotes = useCallback(async () => {
    if (screenState.kind !== 'ready') {
      return
    }
    const nextComments = clearSentMobileDiffComments(screenState.comments)
    await saveReviewNotes(nextComments)
  }, [saveReviewNotes, screenState])

  const markNotesSent = useMarkReviewNotesSent(screenState, saveReviewNotes)
  const { claimNotes, releaseNotes } = useReviewNotesInFlight()

  // From the picker, a send closes it; a direct send has no picker and must not close one opened meanwhile.
  const sendNotes = useCallback(
    async (
      target: MobileReviewNotesTarget,
      requested: readonly DiffComment[],
      fromPicker = true
    ) => {
      // Close first: the screen's line, under the sheet, shows progress and failures.
      if (fromPicker) {
        closeSheet('send')
      }
      const comments = claimNotes(requested)
      if (comments.length === 0) {
        return
      }
      const sendFailed = translate(
        'session.useDiffReviewSendActions.sendFailed',
        'Failed to send notes'
      )
      try {
        if (!client || connState !== 'connected') {
          throw new Error(offlineRefusal())
        }
        triggerSelection()
        setActionError(translate('session.useDiffReviewSendActions.sending', 'Sending…'))
        if ('sessionId' in target) {
          await sendReviewChatMessage(
            client,
            {
              sessionId: target.sessionId,
              noteIds: comments.map((comment) => comment.id),
              text: formatDiffComments(comments)
            },
            sendFailed
          )
        } else {
          const { terminal } = target
          // Before the heal too: its keys would steer the question's menu, and Enter would answer it.
          if (
            hostCapabilities.includes(TERMINAL_AGENT_STATUS_NO_RETRY_RUNTIME_CAPABILITY) &&
            (await reviewTerminalAwaitsAnswer(client, terminal))
          ) {
            throw new Error(
              translate(
                'session.writeNotice.promptPending',
                'The agent is waiting for an answer to a question or approval.'
              )
            )
          }
          // Heal by terminal handle so native-chat image leftovers cannot join review notes.
          if (!(await healMobileNativeChatStaleInput({ client, terminal, deviceToken: null }))) {
            throw new Error(sendFailed)
          }
          const accepted = await sendReviewTerminalText(
            client,
            { terminal, text: formatDiffCommentsForTyping(comments) },
            sendFailed
          )
          if (!accepted) {
            throw new Error(
              translate('session.useDiffReviewSendActions.inputLocked', 'Terminal input is locked')
            )
          }
        }
      } catch (err) {
        releaseNotes(comments)
        triggerError()
        setActionError(err instanceof Error ? err.message : sendFailed)
        return
      }
      try {
        await markNotesSent(comments)
      } catch {
        // The save reports its own failure.
        return
      } finally {
        releaseNotes(comments)
      }
      setActionError(translate('session.useDiffReviewSendActions.notesSent', 'Review notes sent'))
    },
    [
      claimNotes,
      client,
      connState,
      closeSheet,
      hostCapabilities,
      markNotesSent,
      releaseNotes,
      setActionError
    ]
  )

  const createTerminalAndSend = useCallback(
    async (requested: readonly DiffComment[]) => {
      // Close the sheet before a long launch so progress stays visible.
      closeSheet('send')
      // Report instead of throwing because the sheet drops the promise.
      if (!client || connState !== 'connected') {
        triggerError()
        setActionError(offlineRefusal())
        return
      }
      const comments = claimNotes(requested)
      if (comments.length === 0) {
        return
      }
      triggerSelection()
      setActionError(
        translate('session.useDiffReviewSendActions.startingAgent', 'Starting an agent...')
      )
      try {
        // Without an agent picker, use desktop’s default resolution with no saved recipe.
        const result = await launchAgentWithPrompt({
          client,
          hostCapabilities,
          worktreeId,
          prompt: formatDiffComments(comments),
          actionId: null,
          launchSource: 'notes_send'
        })
        const feedback = diffReviewLaunchFeedback(result, hostUpdateLine)
        if (feedback.sent) {
          await markNotesSent(comments)
        } else {
          triggerError()
        }
        setActionError(feedback.message)
      } finally {
        releaseNotes(comments)
      }
    },
    [
      claimNotes,
      client,
      closeSheet,
      connState,
      hostCapabilities,
      hostUpdateLine,
      markNotesSent,
      releaseNotes,
      setActionError,
      worktreeId
    ]
  )

  const openSendSheet = useCallback(async () => {
    if (!client || connState !== 'connected') {
      setActionError(offlineRefusal())
      return
    }
    openSheet({ kind: 'send', load: { kind: 'loading' } })
    try {
      const response = await reviewNotesTargetsRead.request(client, {
        worktree: `id:${worktreeId}`
      })
      const targets = interpretOrThrowRefusalMessage(
        () => reviewNotesTargetsRead.interpret(response),
        translate(
          'session.useDiffReviewSendActions.loadSessionsFailed',
          'Unable to load agent threads'
        )
      )
      updateSendSheet({ kind: 'ready', targets })
    } catch (err) {
      updateSendSheet({
        kind: 'error',
        message:
          err instanceof Error
            ? err.message
            : translate(
                'session.useDiffReviewSendActions.loadSessionsFailed',
                'Unable to load agent threads'
              ),
        targets: []
      })
    }
  }, [client, connState, openSheet, setActionError, updateSendSheet, worktreeId])

  const loadTargets = useCallback(async () => {
    if (!client || connState !== 'connected') {
      throw new Error(offlineRefusal())
    }
    const response = await reviewNotesTargetsRead.request(client, {
      worktree: `id:${worktreeId}`
    })
    return interpretOrThrowRefusalMessage(
      () => reviewNotesTargetsRead.interpret(response),
      translate(
        'session.useDiffReviewSendActions.loadSessionsFailed',
        'Unable to load agent threads'
      )
    )
  }, [client, connState, worktreeId])

  // A note written in the diff goes straight to the workspace's one agent; with none or several, the picker asks.
  const sendNoteNow = useCallback(
    async (comment: DiffComment, listed?: readonly MobileReviewNotesTarget[]) => {
      let targets
      try {
        targets = listed ?? (await loadTargets())
      } catch (err) {
        triggerError()
        setActionError(
          err instanceof Error
            ? err.message
            : translate(
                'session.useDiffReviewSendActions.loadSessionsFailed',
                'Unable to load agent threads'
              )
        )
        return
      }
      const agents = targets.filter((target) => target.agent !== undefined)
      const [onlyAgent] = agents
      if (agents.length === 1 && onlyAgent) {
        return sendNotes(onlyAgent, [comment], false)
      }
      // The list can outlast a sheet the user opened meanwhile; wait for it rather than replace it.
      openSheetWhenIdle({
        kind: 'send',
        load: { kind: 'ready', targets: [...targets] },
        only: [comment.id]
      })
    },
    [loadTargets, openSheetWhenIdle, sendNotes, setActionError]
  )

  return {
    clearSentNotes,
    copyNotes,
    createTerminalAndSend,
    loadTargets,
    openSendSheet,
    sendNoteNow,
    sendNotes
  }
}
