import { useCallback, useMemo } from 'react'
import { translate } from '../../../../i18n/mobile-i18n'
import { recomputeOn } from '../../../../hooks/recompute-on'
import type { AgentSessionSlashCommand } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentId } from '../../../../../../src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from './mobile-native-chat-send'
import type { MobileNativeChatSendOrigin } from '../../transcript/sending/mobile-native-chat-pending-echo'
import type { StructuredMobileSendAttachment } from './use-mobile-structured-send-with-outcome'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { returnMobileNativeChatDraftAttachments } from '../drafts/mobile-native-chat-draft-inputs'
import {
  readMobileNativeChatPickedSkills,
  readMobileNativeChatSkillOrigin,
  type MobileNativeChatReturnedSend
} from '../drafts/mobile-native-chat-draft-store'
import {
  beginMobileNativeChatInFlightSend,
  noteMobileNativeChatInFlightDrawn,
  readMobileNativeChatInFlightSend,
  settleMobileNativeChatInFlightSend
} from './mobile-native-chat-in-flight-sends'
import type { MobileStructuredSends } from './use-mobile-structured-sends'
import { standingQueuedSendId } from './mobile-native-chat-queued-send-id'
import { isSlashCommandDraft } from '../../../../../../src/shared/native-chat/input/commands/native-chat-slash-commands'
import { unconfirmedSendRestoredMessage } from './use-mobile-native-chat-unconfirmed-sends'

export function useMobileStructuredNativeChatSendBridge(args: {
  agent: StructuredAgentId | undefined
  sessionCommands?: readonly AgentSessionSlashCommand[]
  sendStructured: (
    text: string,
    images?: string[],
    deadline?: number,
    attachments?: readonly StructuredMobileSendAttachment[],
    skills?: readonly AgentJournalSkillRef[],
    intent?: MobileNativeChatSendIntent
  ) => Promise<MobileNativeChatSendOutcome>
  captureSendOrigin: (text: string) => MobileNativeChatSendOrigin | null
  clearDraftForSend: (origin: MobileNativeChatSendOrigin, text: string) => void
  restoreRejectedDraft: (
    origin: MobileNativeChatSendOrigin,
    text: string,
    returned: MobileNativeChatReturnedSend
  ) => void
  holdUnconfirmed: MobileStructuredSends['holdUnconfirmed']
  onSendError: (message: string) => void
  /** A message the host took; commands and goal changes mint no message and never call it. */
  onMessageAccepted?: () => void
}): {
  send: (text: string, images?: string[]) => Promise<boolean>
  sendWithOutcome: (
    text: string,
    images?: string[],
    deadline?: number,
    attachments?: readonly StructuredMobileSendAttachment[],
    sentAt?: number,
    intent?: MobileNativeChatSendIntent
  ) => Promise<MobileNativeChatSendOutcome>
} {
  const {
    agent,
    captureSendOrigin,
    clearDraftForSend,
    holdUnconfirmed,
    onMessageAccepted,
    onSendError,
    restoreRejectedDraft,
    sendStructured,
    sessionCommands
  } = args
  const sendWithOutcome = useMemo(
    () =>
      recomputeOn(
        [agent, sessionCommands],
        () =>
          async (
            text: string,
            images?: string[],
            deadline?: number,
            attachments?: readonly StructuredMobileSendAttachment[],
            _sentAt?: number,
            intent?: MobileNativeChatSendIntent
          ): Promise<MobileNativeChatSendOutcome> => {
            const origin = captureSendOrigin(text.trimEnd())
            if (!origin) {
              onSendError(
                translate('chat.sendError.notSentDisconnected', 'Message not sent (disconnected)')
              )
              return 'rejected'
            }
            // A queued message never sat in the composer, so its send leaves the composer alone.
            const queued = intent?.queued
            const skills = queued
              ? [...queued.skills]
              : readMobileNativeChatPickedSkills(origin.draftKey)
            const skillOrigin = queued
              ? queued.skillOrigin
              : readMobileNativeChatSkillOrigin(origin.draftKey, origin.draftQuestion ?? null)
            if (!queued) {
              clearDraftForSend(origin, text)
            }
            // Saved, journal id included, in the same write as the clear, so a kill mid-send can be checked against the journal.
            const clientMessageId = standingQueuedSendId(queued?.clientMessageId)
            const inFlightId = beginMobileNativeChatInFlightSend(origin, 'structured', text, {
              clientMessageId,
              command: intent?.goal === true || isSlashCommandDraft(text),
              skillOrigin,
              intent
            })
            const returnedText = () =>
              returnMobileNativeChatDraftAttachments(
                origin.draftDestination,
                intent?.carried?.images ?? [],
                intent?.carried?.files ?? [],
                text
              )
            const created: { clientMessageId?: string } = {}
            const outcome = await sendStructured(text, images, deadline, attachments, skills, {
              ...intent,
              skillOrigin,
              clientMessageId,
              onCreated: (id) => {
                created.clientMessageId = id
                noteMobileNativeChatInFlightDrawn(inFlightId)
                intent?.onCreated?.(id)
              }
            })
            const handBack = () => {
              if (!queued) {
                restoreRejectedDraft(origin, returnedText(), { skillOrigin, skills })
              }
            }
            if (outcome === 'unknown' && created.clientMessageId) {
              // A journal echo can settle the send while the confirmation read is out.
              holdUnconfirmed(created.clientMessageId, () => {
                if (queued && !readMobileNativeChatInFlightSend(queued.id)) {
                  return
                }
                handBack()
                intent?.onHandBack?.()
                onSendError(unconfirmedSendRestoredMessage())
                settleMobileNativeChatInFlightSend(inFlightId)
              })
              return outcome
            }
            if (outcome === 'unknown') {
              // A host command whose reply was lost minted no journal id; its text returns now, as a terminal chat's does.
              if (queued) {
                intent?.onHandBack?.()
              } else {
                restoreRejectedDraft(origin, returnedText(), {
                  skillOrigin,
                  skills,
                  preserveConversationCommands: true
                })
              }
              settleMobileNativeChatInFlightSend(inFlightId)
              return outcome
            }
            if (outcome === 'rejected') {
              handBack()
            } else if (outcome === 'accepted' && created.clientMessageId && intent?.goal !== true) {
              onMessageAccepted?.()
            }
            settleMobileNativeChatInFlightSend(inFlightId)
            return outcome
          }
      ),
    [
      agent,
      captureSendOrigin,
      clearDraftForSend,
      holdUnconfirmed,
      onMessageAccepted,
      onSendError,
      restoreRejectedDraft,
      sendStructured,
      sessionCommands
    ]
  )
  const send = useCallback(
    async (
      text: string,
      images?: string[],
      deadline?: number,
      attachments?: readonly StructuredMobileSendAttachment[]
    ) => (await sendWithOutcome(text, images, deadline, attachments)) !== 'rejected',
    [sendWithOutcome]
  )
  return { send, sendWithOutcome }
}
