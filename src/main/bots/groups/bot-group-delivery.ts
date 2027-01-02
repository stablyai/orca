import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { z } from 'zod'
import { BOT_IS_MOVING } from '#shared/bots/move/bot-move'
import {
  botGroupRemoteKey,
  type BotGroupMessage,
  type BotGroupSend,
  type BotGroupTurn
} from '#shared/bots/groups/bot-group'
import { isBotGroupPersonPost } from '#shared/bots/groups/bot-group-turn-takeovers'
import { botGroupPostReach } from '#shared/bots/groups/bot-group-post-reach'
import { titleThread } from './bot-group-thread-rename'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import * as attachments from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { hasAttachmentStoreReference } from '../chats/bot-attachment-images'
import { admitBotGroupMessageAttachments, botGroupMessageSummary } from './bot-group-attachments'
import { isGroupStorageBusy, retryBotGroupWrite } from './bot-group-write-retry'
import { UnreadableBotGroupError } from '../../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { botWorkAttempt, pendingBotWorkResume } from '../../runtime/construction/bot-work-allowed'
import { AutomationLaunchWithdrawnError } from '../../automations/launch/automation-launch-gate'
import { isHostShuttingDown } from '../../host/host-shutdown-state'
import { requireStructuredHost } from '../chats/bot-chat-session'
import { structuredAgentSessionCompactBody } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import { botRunAdmission, type BotRunFields } from '../runs/bot-run-message-body'
import { requireGroupBots } from './bot-group-membership'
import type { BotGroupRuntime } from './bot-group-runtime'
import { settleDeadGroupMailTurns } from './bot-group-dead-mail-turns'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import {
  assertTurnActive,
  recordTurnError,
  ThreadDeletionInProgressError
} from './bot-group-stopped-turn'
import { botGroupTurnBody } from './bot-group-turn-body'
import { botSessionCliCommand } from '../chats/bot-session-cli-command'
import { botGroupRoomTitle } from './bot-group-member-chat-names'
import { sendGroupTurnInMode } from './bot-group-follow-up-delivery'
import { deliverRemoteAsks } from './bot-group-remote'
import { placeRemoteAnswers, presentPageAnswers } from './bot-group-remote-answers'
import { remoteAsksFor, type RemoteQuestion } from './bot-group-remote-question'
import { otherMemberNames } from './bot-group-remote-members'
import { presentBotGroupPageMessage } from './bot-group-turn-rows'

export type SendBotGroupMessageOptions = {
  /** This host's own window sent: local dropped images are copied into the store. */
  local?: boolean
}

export async function sendBotGroupMessage(
  groups: BotGroupRuntime,
  input: z.infer<typeof BotGroupSend>,
  options: SendBotGroupMessageOptions = {}
): Promise<BotGroupMessage> {
  // The remote questions of a post stored by this call; a replayed send dispatches none.
  let remoteQuestions: Map<string, RemoteQuestion> | null = null
  const message = await runKeyedSerializedOperation(groups.queues, input.groupId, async () => {
    const existing = groups.store.message(input.messageId)
    if (existing) {
      if (
        existing.groupId !== input.groupId ||
        existing.threadId !== input.threadId ||
        existing.text !== input.text ||
        (existing.images?.length ?? 0) !== (input.images?.length ?? 0)
      ) {
        throw new BotFailureError('groupMessageIdReused')
      }
      return existing
    }
    const group = groups.store.room(input.groupId, input.threadId)
    if (group.revision !== input.revision) {
      throw new BotFailureError('groupChangedBeforeSend')
    }
    if (group.members.length === 0) {
      throw new BotFailureError('groupEmptyBeforeSend')
    }
    const bots = requireGroupBots(
      groups,
      group.members.map((member) => member.botId)
    )
    const requestedImages = input.images ?? []
    const { audience, command } = botGroupPostReach(input.text, requestedImages.length, group, bots)
    if (requestedImages.length > 0 || hasAttachmentStoreReference(input.text)) {
      await groups.runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
    }
    const images = await admitBotGroupMessageAttachments(
      {
        store: attachments.getAgentSessionAttachmentStore(),
        local: options.local === true,
        claim: attachments.getAgentSessionAttachmentClaimer(),
        memberSessionIds: group.members.map((member) => member.sessionId)
      },
      input.text,
      requestedImages
    )
    const { turns, contexts, history, completed } = await reserveGroupTurns(
      groups,
      group,
      input.threadId,
      bots,
      audience
    )
    const remote = remoteAsksFor(
      group,
      audience,
      { id: input.messageId, text: input.text, images, ...(command ? { command } : {}) },
      {
        groupName: groups.store.get(group.id).name,
        peerNames: (member) => otherMemberNames(group, bots, botGroupRemoteKey(member)),
        history,
        completed,
        postOf: (id) => groups.store.message(id)
      },
      options.local === true
    )
    const stored = groups.store.append(
      {
        id: input.messageId,
        groupId: group.id,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        author: { kind: 'owner' },
        text: input.text,
        ...(input.followUps ? { followUps: input.followUps } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(command ? { command } : {}),
        createdAt: Date.now(),
        turns,
        ...(remote ? { remoteAsks: remote.asks } : {})
      },
      contexts,
      botGroupMessageSummary
    )
    if (input.threadId && !command) {
      titleThread(groups, input.threadId, stored)
    }
    remoteQuestions = remote?.questions ?? null
    return stored
  })
  // Marks its asks in flight before any reader can see the post.
  void deliverRemoteAsks(groups, message, remoteQuestions)
  groups.changed(message.groupId)
  for (const turn of message.turns) {
    // Ends the move of a bot that is being moved, whose turn goes on as soon as the bot stays.
    groups.runtime.parts.bots.records.departures.turnsAway(turn.botId)
    void deliverTurn(groups, message, turn)
  }
  return message
}

/** Resolves to the sent body's fingerprint once the member's session took the turn. `run`: the
 *  automation run this post is, sent as that run like a run in any other chat. */
export async function deliverTurn(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  turn: BotGroupTurn,
  run?: BotRunFields,
  owns: () => boolean = groups.ownsDatabase
): Promise<string | undefined> {
  if (groups.deliveries.has(turn.operationId)) {
    return undefined
  }
  const { departures } = groups.runtime.parts.bots.records
  if (!run && departures.leaving().has(turn.botId)) {
    // Stays pending: it goes on once the bot stays (releaseHeldBotMail), or ends as the bot leaves the room.
    return undefined
  }
  async function submit(context: string, isCurrent: () => boolean): Promise<string | undefined> {
    const host = await requireStructuredHost(groups.runtime, { refuseDuringShutdown: true })
    const journal = isCurrent() && (await host.journalReads(turn.sessionId))
    if (!journal || (await journal.operationSent(turn.operationId))) {
      return undefined
    }
    const beforeRun = () => {
      if (!isCurrent()) {
        throw new Error('Group delivery stopped.')
      }
      if (!run && (message.automationRun || message.memorySource)) {
        const replay = message.automationRun
        const saved =
          replay &&
          groups.runtime.parts.commands.automations
            .listRuns(replay.automation.id)
            .find((entry) => entry.id === replay.runId)
        if (saved?.status !== 'dispatching' && saved?.status !== 'dispatched') {
          throw new AutomationLaunchWithdrawnError()
        }
      }
      assertTurnActive(groups, message, turn, run)
    }
    beforeRun()
    // A hand-off serves the person's post it continues, whose words and images it carries.
    const original =
      (message.mentioned && message.rootRequestId && groups.store.message(message.rootRequestId)) ||
      message
    const group = groups.store.get(message.groupId)
    const body = message.command
      ? structuredAgentSessionCompactBody(message.command.instructions)
      : botGroupTurnBody({
          message,
          original,
          botName: turn.botName,
          roomName: group.name,
          threadTitle: message.threadId ? botGroupRoomTitle(group, message.threadId) : undefined,
          peerNames: otherMemberNames(group, groups.runtime.parts.bots.records.list(), turn.botId),
          context,
          run,
          cliCommand: botSessionCliCommand(turn.sessionId)
        })
    const outcome = await sendGroupTurnInMode(groups, message, run, {
      kind: 'structured-session',
      host,
      sessionId: turn.sessionId,
      callerKey: `bot-group:${message.threadId ?? message.groupId}:${turn.botId}`,
      turn: {
        body,
        operationId: turn.operationId,
        expectedRuntimeFence: host.deps.store.requireWritableRecord(turn.sessionId).lease
          .runtimeFence,
        // A person's card waits for Resume after a restart or failure, which no room offers.
        ...(!run && !message.command && isBotGroupPersonPost(message)
          ? { personsMessage: true }
          : {}),
        beforeRun,
        admitting: beforeRun,
        ...botRunAdmission(run, beforeRun, turn.sessionId, turn.operationId, body)
      }
    })
    if (outcome.kind === 'refused') {
      throw new Error(outcome.refusal.message)
    }
    return agentSessionSendBodyFingerprint(turn.sessionId, body)
  }

  groups.deliveries.add(turn.operationId)
  try {
    while (!isHostShuttingDown() && !groups.db?.isClosed) {
      const pendingDeletion = message.threadId
        ? groups.threadDeletionInFlight?.(message.groupId, message.threadId)
        : undefined
      if (pendingDeletion) {
        await pendingDeletion
        continue
      }
      let resume: Promise<void> | undefined
      const isCurrent = botWorkAttempt(() => {
        if (isHostShuttingDown() || groups.db?.isClosed) {
          return false
        }
        resume = pendingBotWorkResume(groups.runtime)
        return !resume && (owns?.() ?? true)
      })
      const attempt = { runtime: groups.runtime, ownsDatabase: isCurrent }
      let deferredDeletion: Promise<void> | undefined
      const result = await retryBotGroupWrite(attempt, async () => {
        const context = groups.store.pendingContext(turn.operationId)
        if (context === null) {
          return
        }
        try {
          return { fingerprint: await submit(context, isCurrent) }
        } catch (error) {
          if (error instanceof ThreadDeletionInProgressError) {
            deferredDeletion = error.settled
            return
          }
          if (error instanceof UnreadableBotGroupError) {
            return
          }
          if (isGroupStorageBusy(error)) {
            throw error
          }
          // The move began after the look above. Stays pending too, or the bot has stayed since.
          if (!run && error instanceof Error && error.message === BOT_IS_MOVING) {
            return { moving: departures.leaving().has(turn.botId) }
          }
          return { error }
        }
      })
      if (deferredDeletion) {
        await deferredDeletion
        continue
      }
      if (result && 'moving' in result) {
        if (result.moving) {
          departures.turnsAway(turn.botId)
          return undefined
        }
        continue
      }
      const fingerprint = result?.fingerprint
      if (result) {
        await retryBotGroupWrite(attempt, () => {
          if ('error' in result) {
            recordTurnError(groups, message.id, turn.operationId, result.error)
          }
          groups.store.delivered([turn.operationId])
          groups.changed(message.groupId)
        })
      }
      if (resume) {
        // Keep the live launch gate and operation until the launcher receives the retry's result.
        if (run && !fingerprint) {
          await resume
          continue
        }
        void resume
          .then(() => deliverTurn(groups, message, turn, run, owns))
          .catch((error: unknown) => console.warn('[bot-groups] could not resume a turn', error))
      }
      return fingerprint
    }
    return undefined
  } catch (error) {
    console.warn('[bot-groups] could not settle a pending turn', error)
    return undefined
  } finally {
    groups.deliveries.delete(turn.operationId)
  }
}

// Why: a page rides in one 4 MiB remote reply with the group record; the same scale as a replies batch.
const BOT_GROUP_PAGE_BUDGET = 1024 * 1024

/** One room's latest page: its newest posts that fit the page budget, at least one. Its `group`
 *  carries that room's member sessions. */
export function readBotGroup(
  groups: BotGroupRuntime,
  groupId: string,
  beforeSequence?: number,
  threadId?: string
) {
  const group = groups.store.room(groupId, threadId)
  const read = () => groups.store.roomMessages(groupId, threadId, 40, beforeSequence)
  const stored = read()
  const { outdated } = placeRemoteAnswers(groups, stored)
  const messages = outdated ? read() : stored
  if (outdated) {
    groups.changed(groupId)
  }
  settleDeadGroupMailTurns(groups, messages)
  const page = presentPageAnswers(messages).map(presentBotGroupPageMessage)
  let start = page.length
  for (let bytes = 0; start > 0; start -= 1) {
    bytes += Buffer.byteLength(JSON.stringify(page[start - 1])) + 1
    if (bytes > BOT_GROUP_PAGE_BUDGET && start < page.length) {
      break
    }
  }
  return {
    group,
    messages: page.slice(start),
    hasEarlier:
      start > 0 ||
      (messages.length > 0 &&
        groups.store.roomMessages(groupId, threadId, 1, messages[0].sequence).length > 0)
  }
}
