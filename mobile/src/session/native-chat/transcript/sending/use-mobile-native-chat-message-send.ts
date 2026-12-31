import { useCallback, type MutableRefObject } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  clearMobileNativeChatInput,
  openMobileNativeChatSendBudget,
  readMobileNativeChatInputClear,
  sendMobileNativeChatMessageWithOutcome,
  typeMobileNativeChatCommandWithOutcome,
  type MobileNativeChatOwnInputs,
  type MobileNativeChatSendIntent,
  type MobileNativeChatSendOutcome
} from '../../composer/delivery/mobile-native-chat-send'
import type { CatalogCommandDelivery } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { isSlashCommandDraft } from '../../../../../../src/shared/native-chat/input/commands/native-chat-slash-commands'
import {
  clearMobileNativeChatInputStale,
  healMobileNativeChatStaleInput
} from '../../composer/delivery/mobile-native-chat-stale-input'
import { classifyMobileNativeChatSend } from '../../composer/delivery/mobile-native-chat-send-classification'
import {
  readMobileNativeChatSkillOrigin,
  type MobileNativeChatReturnedSend
} from '../../composer/drafts/mobile-native-chat-draft-store'
import { nativeChatSendTextOwner } from './mobile-native-chat-send-text-owner'
import {
  beginMobileNativeChatInFlightSend,
  readMobileNativeChatInFlightSend,
  settleMobileNativeChatInFlightSend
} from '../../composer/delivery/mobile-native-chat-in-flight-sends'
import {
  acquireMobileNativeChatTerminalWrite,
  releaseMobileNativeChatTerminalWrite
} from '../../composer/delivery/mobile-native-chat-terminal-write-lock'
import type { MobileNativeChatSendOrigin } from './mobile-native-chat-pending-echo'
import type { MobileNativeChatSendErrorReporter } from '../../composer/delivery/use-mobile-native-chat-send-error'
import * as sendCopy from '../../composer/delivery/use-mobile-native-chat-unconfirmed-sends'
import type { MobileNativeChatLaunchDraftSeed } from '../../composer/drafts/use-mobile-native-chat-launch-draft-seed'
import { buildNativeChatPasteBytes } from '../../../../../../src/shared/native-chat/input/composer/native-chat-paste-bytes'

export type MobileNativeChatMessageSend = {
  send: (text: string, images?: string[]) => Promise<boolean>
  // Preserve unknown for callers healing pre-pasted input; spend their existing action deadline across paste and text.
  sendWithOutcome: (
    text: string,
    images?: string[],
    deadline?: number,
    // Only a structured send carries them; a terminal chat's images were pasted before this.
    _attachments?: readonly unknown[],
    sentAt?: number,
    intent?: MobileNativeChatSendIntent
  ) => Promise<MobileNativeChatSendOutcome>
  dispatchCommand: (
    text: string,
    options?: { delivery?: CatalogCommandDelivery }
  ) => Promise<MobileNativeChatSendOutcome>
}

export function useMobileNativeChatMessageSend(args: {
  client: RpcClient | null
  enabled: boolean
  /** The host clears, pastes and types from one request, so a page left right after Send still sends. */
  sendsWhole: boolean
  handleRef: MutableRefObject<string | null>
  deviceTokenRef: MutableRefObject<string | null>
  agentRef: MutableRefObject<string | null>
  // Capture control-send scope before await so later tab switches cannot record options on the wrong tab.
  commandSendRef: MutableRefObject<(command: string) => void>
  captureSendOrigin: (text: string, sentAt?: number) => MobileNativeChatSendOrigin | null
  readSeededLaunchDraftSeed: () => MobileNativeChatLaunchDraftSeed | null
  clearDraftForSend: (origin: MobileNativeChatSendOrigin, text: string) => void
  restoreRejectedDraft: (
    origin: MobileNativeChatSendOrigin,
    text: string,
    returned: MobileNativeChatReturnedSend
  ) => void
  showSend: (
    id: string,
    origin: MobileNativeChatSendOrigin,
    text: string,
    images?: string[]
  ) => void
  refuseSend: (id: string, resend: MobileNativeChatOwnInputs) => void
  withdrawSend: (id: string) => void
  holdUnconfirmedSend: (
    origin: MobileNativeChatSendOrigin,
    text: string,
    onUnconfirmed: () => void,
    inFlightId?: string | null
  ) => void
  onSendError: MobileNativeChatSendErrorReporter
  /** An accepted send read as chat; slash commands never call it. */
  onMessageAccepted?: () => void
}): MobileNativeChatMessageSend {
  const {
    client,
    enabled,
    sendsWhole,
    handleRef,
    deviceTokenRef,
    agentRef,
    commandSendRef,
    captureSendOrigin,
    readSeededLaunchDraftSeed,
    clearDraftForSend,
    restoreRejectedDraft,
    showSend,
    refuseSend,
    withdrawSend,
    holdUnconfirmedSend,
    onSendError,
    onMessageAccepted
  } = args

  const sendMessage = useCallback(
    async (
      draftText: string,
      images: string[] | undefined,
      syncComposer: boolean,
      recordControlSend: boolean,
      sharedDeadline?: number,
      sentAt?: number,
      intent?: MobileNativeChatSendIntent
    ): Promise<MobileNativeChatSendOutcome> => {
      // Trim only outgoing bytes to prevent rapid-send concatenation; restore the exact typed draft on rejection.
      const text = draftText.trimEnd()
      const handle = handleRef.current
      const origin = captureSendOrigin(text, sentAt)
      const agent = agentRef.current
      const recordCommand = commandSendRef.current
      // Connection drops precede lease collapse by one render; gate immediately to avoid waiting the whole send budget.
      if (!client || !handle || !origin || !enabled) {
        onSendError(sendCopy.messageNotSentDisconnectedText())
        return 'rejected'
      }
      const deadline = sharedDeadline ?? openMobileNativeChatSendBudget()
      // A picked skill leading the draft is chat, as on desktop; read it before the clear forgets it.
      const owner = nativeChatSendTextOwner(intent, syncComposer ? restoreRejectedDraft : null)
      const skillOrigin =
        owner.skillOrigin ??
        readMobileNativeChatSkillOrigin(origin.draftKey, origin.draftQuestion ?? null)
      // Clear optimistically before slow/lost acknowledgements; only definite rejection restores the draft.
      if (syncComposer) {
        clearDraftForSend(origin, draftText)
      }
      const seededLaunchDraft = readSeededLaunchDraftSeed()
      const classification = classifyMobileNativeChatSend(agent, text, skillOrigin)
      // Saved in the same write as the clear, so a kill before the outcome cannot lose the text.
      const inFlightId = owner.owned
        ? beginMobileNativeChatInFlightSend(origin, 'terminal', draftText, {
            command: classification !== 'chat',
            skillOrigin,
            intent
          })
        : null
      // Drawn in the same commit that empties the box, so the words never leave the screen.
      const shownId = classification === 'chat' ? inFlightId : null
      if (shownId) {
        showSend(shownId, origin, text, images)
      }
      const refuse = (): 'rejected' => {
        if (shownId && !intent?.fromOfflineQueue) {
          const { images: sentImages = [] } = intent?.queued ?? intent?.carried ?? {}
          refuseSend(shownId, {
            id: shownId,
            images: sentImages,
            files: [],
            skills: readMobileNativeChatInFlightSend(shownId)?.send.skills ?? [],
            skillOrigin
          })
          onSendError(sendCopy.messageNotSentText(), { shownInChat: true })
          return 'rejected'
        }
        if (shownId) {
          withdrawSend(shownId)
        }
        if (syncComposer) {
          owner.giveBack(origin, draftText, { skillOrigin })
        }
        settleMobileNativeChatInFlightSend(inFlightId)
        onSendError(sendCopy.messageNotSentText())
        return 'rejected'
      }
      const typesCodexCommand =
        agent === 'codex' &&
        classification !== 'chat' &&
        isSlashCommandDraft(text) &&
        !images?.length
      if (sendsWhole) {
        // The one request below does all of it.
      } else if (intent?.pasteImages) {
        if (!(await intent.pasteImages())) {
          return refuse()
        }
      } else if (!images?.length) {
        // A paste an earlier send left in the prompt would ride along with this text.
        const healed = await healMobileNativeChatStaleInput({
          client,
          terminal: handle,
          deviceToken: deviceTokenRef.current,
          deadline
        })
        if (!healed) {
          return refuse()
        }
        const clearInput = await readMobileNativeChatInputClear({
          client,
          terminal: handle,
          deadline,
          ...(seededLaunchDraft ? { seededText: seededLaunchDraft.text } : {})
        })
        const cleared = await clearMobileNativeChatInput({
          client,
          terminal: handle,
          clearInput,
          deadline,
          ...(deviceTokenRef.current
            ? { mobileClient: { id: deviceTokenRef.current, type: 'mobile' } }
            : {})
        })
        if (!cleared) {
          return refuse()
        }
      }
      const mobileClient = deviceTokenRef.current
        ? { id: deviceTokenRef.current, type: 'mobile' as const }
        : undefined
      const resolvedLaunchDraft =
        (syncComposer || (intent?.queued && !intent.fromOfflineQueue)) &&
        typeof seededLaunchDraft?.createdAt === 'number'
          ? { text: seededLaunchDraft.text, createdAt: seededLaunchDraft.createdAt }
          : undefined
      const outcome = typesCodexCommand
        ? await typeMobileNativeChatCommandWithOutcome({
            client,
            terminal: handle,
            command: text,
            ...(resolvedLaunchDraft ? { resolvedLaunchDraft } : {}),
            ...(mobileClient ? { mobileClient } : {}),
            whole: sendsWhole,
            deadline
          })
        : await sendMobileNativeChatMessageWithOutcome({
            client,
            terminal: handle,
            text: buildNativeChatPasteBytes(text),
            ...(sendsWhole
              ? { clearInput: true as const, precedingWrites: intent?.imageWrites?.() }
              : {}),
            ...(images?.length && !text ? { submitsPrompt: true as const } : {}),
            ...(resolvedLaunchDraft ? { resolvedLaunchDraft } : {}),
            deadline,
            ...(mobileClient ? { mobileClient } : {})
          })
      if (outcome === 'unknown') {
        if (classification === 'chat') {
          // Lost acknowledgement proves no failure; wait for the transcript, then hand back text it never showed.
          holdUnconfirmedSend(
            origin,
            text,
            () => {
              // A TUI holds a mid-turn send with no transcript row until the turn ends, so its absence proves nothing.
              if (!owner.owned || origin.queuedDuringWorkingEpoch !== undefined) {
                onSendError(sendCopy.unconfirmedSendMessage())
                return
              }
              if (shownId) {
                withdrawSend(shownId)
              }
              owner.giveBack(origin, draftText, { skillOrigin })
              onSendError(sendCopy.unconfirmedSendRestoredMessage())
            },
            inFlightId
          )
        } else {
          owner.giveBack(origin, draftText, {
            skillOrigin,
            preserveConversationCommands: true
          })
          settleMobileNativeChatInFlightSend(inFlightId)
          onSendError(sendCopy.unconfirmedSendMessage())
        }
        return 'unknown'
      }
      if (outcome === 'rejected') {
        return refuse()
      }
      settleMobileNativeChatInFlightSend(inFlightId)
      if (sendsWhole) {
        clearMobileNativeChatInputStale(handle)
      }
      if (classification === 'chat') {
        onMessageAccepted?.()
      }
      if (classification !== 'chat' && recordControlSend) {
        // The session-option catalog can recognize controls omitted from the
        // autocomplete catalog (for example Claude `/model` and `/fast`).
        recordCommand(text.trim())
      }
      return 'accepted'
    },
    [
      agentRef,
      captureSendOrigin,
      clearDraftForSend,
      client,
      commandSendRef,
      deviceTokenRef,
      enabled,
      handleRef,
      holdUnconfirmedSend,
      onMessageAccepted,
      onSendError,
      readSeededLaunchDraftSeed,
      refuseSend,
      restoreRejectedDraft,
      sendsWhole,
      showSend,
      withdrawSend
    ]
  )

  const sendWithOutcome = useCallback(
    (
      text: string,
      images?: string[],
      deadline?: number,
      _attachments?: readonly unknown[],
      sentAt?: number,
      intent?: MobileNativeChatSendIntent
    ) => sendMessage(text, images, !intent?.queued, true, deadline, sentAt, intent),
    [sendMessage]
  )

  const send = useCallback(
    async (text: string, images?: string[]): Promise<boolean> =>
      (await sendWithOutcome(text, images)) !== 'rejected',
    [sendWithOutcome]
  )

  // Lock option commands against send body/Enter spacing or they can become part of the user prompt.
  const dispatchCommand = useCallback(
    async (
      text: string,
      _options?: { delivery?: CatalogCommandDelivery }
    ): Promise<MobileNativeChatSendOutcome> => {
      const terminal = handleRef.current
      if (terminal && !acquireMobileNativeChatTerminalWrite(terminal)) {
        return 'rejected'
      }
      try {
        if (agentRef.current === 'codex') {
          if (!client || !terminal || !enabled) {
            return 'rejected'
          }
          const deadline = openMobileNativeChatSendBudget()
          const mobileClient = deviceTokenRef.current
            ? { id: deviceTokenRef.current, type: 'mobile' as const }
            : undefined
          if (
            !(await healMobileNativeChatStaleInput({
              client,
              terminal,
              deviceToken: deviceTokenRef.current,
              deadline
            }))
          ) {
            return 'rejected'
          }
          return await typeMobileNativeChatCommandWithOutcome({
            client,
            terminal,
            command: text,
            ...(mobileClient ? { mobileClient } : {}),
            whole: sendsWhole,
            deadline
          })
        }
        return await sendMessage(text, undefined, false, false)
      } finally {
        if (terminal) {
          releaseMobileNativeChatTerminalWrite(terminal)
        }
      }
    },
    [client, deviceTokenRef, enabled, handleRef, sendMessage, sendsWhole]
  )

  return { send, sendWithOutcome, dispatchCommand }
}
