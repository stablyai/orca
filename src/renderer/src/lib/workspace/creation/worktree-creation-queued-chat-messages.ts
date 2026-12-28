import { captureNativeChatStagedInput } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import type { StructuredAgentSessionAttachmentPreparation } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-slot'
import { sendStructuredAgentSessionMessage } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { returnMessageToComposer } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'
import { STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-runtime'
import {
  structuredAgentSessionSendBody,
  type StructuredAgentSessionAttachment
} from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { structuredAgentSessionTargetForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isAgentSessionHandleProvider } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStore } from '@/store/index'
import {
  captureNativeChatComposerSubmission,
  releaseNativeChatComposerSubmission,
  type DraftSubmission
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { getStructuredAgentSessionLaunchOwner } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import {
  MAX_BLOCKS,
  MAX_SKILL_REFS,
  structuredAgentSessionBlocksTooLarge
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  offsetSentImagePromptMarkers,
  sentImagePromptMarkers
} from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import {
  pendingCreationHeldChatMessage,
  type PendingQueuedChatMessage,
  type PendingWorktreeCreation
} from './pending-worktree-creation'

const SLOT_POLL_MS = 200

type QueuedInput = {
  codexAudio: boolean
  pickedAudio: PendingQueuedChatMessage['pickedAudio']
  id: string
  text: string
  attachments: StructuredAgentSessionAttachment[]
  skills: PendingQueuedChatMessage['skills']
  files: ReturnType<typeof captureNativeChatStagedInput>
}

export type PendingCreationQueuedChatDelivery = {
  /** Lets go of the staged files when the messages will not be delivered. */
  release: () => void
  /** The first message's images, as its send takes them. */
  heldAttachments: StructuredAgentSessionAttachment[] | undefined
  /** Starts delivery to the chat this tab opened; resolves true once all messages recorded. */
  deliverToTab: (
    tabId: string | null,
    firstMessage: Promise<{ delivered: boolean }> | undefined
  ) => Promise<boolean>
  /** Sends them in order right after the first message; what the chat does not take goes to its composer. */
  deliver: (args: {
    sessionId: string
    target: RuntimeClientTarget
    /** The agent always takes a message mid-turn without cancelling it, so these join the opening turn. */
    joinsTurn: boolean
    /** Whether the first message reached the chat; false keeps the rest from overtaking it. */
    firstMessage: Promise<boolean>
    isLive: () => boolean
    /** Leave to write the chat's draft, taken while its tab is open; removing its workspace revokes it. */
    draftClaim?: DraftSubmission
  }) => Promise<boolean>
}

function sendAttachments(
  images: NonNullable<PendingQueuedChatMessage['attachments']>
): StructuredAgentSessionAttachment[] {
  return images.map(({ path, connectionId }) => ({
    path,
    previewUri: '',
    ...(connectionId ? { connectionId } : {})
  }))
}

export function batchPendingChatMessages(
  pending: PendingWorktreeCreation | undefined
): PendingWorktreeCreation | undefined {
  const queued = pending?.queuedChatMessages
  if (!pending || !queued?.length) {
    return pending
  }
  const first = pendingCreationHeldChatMessage(pending)
  if (first === null) {
    return pending
  }
  const attachments = [...(pending.heldChatAttachments ?? [])]
  const audio = [...(pending.heldChatAudio ?? [])]
  const previousPicks =
    pending.request.agent === 'codex' ? new Set(audio.map((span) => span.path)) : undefined
  let text = first
  for (const message of queued) {
    const images = message.attachments ?? []
    if (text && message.text) {
      text += '\n\n'
    }
    const picks = message.pickedAudio ?? []
    // A single prompt sends each recording once. Keep separate messages for independent picks.
    if (previousPicks && picks.some((span) => previousPicks.has(span.path))) {
      return pending
    }
    // Picks are in source order. Growing [Image #9] to [Image #10] moves only later picks.
    let next = 0
    let offset = text.length
    const appendAudioBefore = (position: number, delta = 0): void => {
      while (next < picks.length && picks[next].start < position) {
        const span = picks[next++]
        previousPicks?.add(span.path)
        audio.push({ ...span, start: offset + span.start, end: offset + span.end })
      }
      offset += delta
    }
    text += offsetSentImagePromptMarkers(
      message.text,
      images.length,
      attachments.length,
      appendAudioBefore
    )
    appendAudioBefore(message.text.length)
    attachments.push(...images)
  }
  // A typed marker matching no picture of its own message would pass for one of the joined pictures.
  const typedMarkerWouldMatchPicture = [
    { text: first, attachments: pending.heldChatAttachments },
    ...queued
  ].some((message) =>
    sentImagePromptMarkers(message.text).some(
      ({ number }) => number > (message.attachments?.length ?? 0) && number <= attachments.length
    )
  )
  if (typedMarkerWouldMatchPicture) {
    return pending
  }
  const skills = [
    ...(pending.heldChatSkills ?? []),
    ...queued.flatMap((message) => message.skills ?? [])
  ]
  // Keep separate delivery when one send would exceed the host's limits.
  const { blocks } = structuredAgentSessionSendBody(text, sendAttachments(attachments), [], audio)
  if (
    skills.length > MAX_SKILL_REFS ||
    blocks.length > MAX_BLOCKS ||
    structuredAgentSessionBlocksTooLarge(blocks)
  ) {
    return pending
  }
  return {
    ...pending,
    heldChatMessage: text,
    heldChatAudio: audio.length ? audio : undefined,
    heldChatAttachments: attachments.length ? attachments : undefined,
    heldChatSkills: skills.length ? skills : undefined,
    queuedChatMessages: undefined
  }
}

/** Whether the agent always takes a message mid-turn without cancelling that turn. Only Claude and
 *  Codex, which inject on every session, and only where their host does not list them otherwise;
 *  other agents may settle steering once their session starts, and without it a mid-turn send
 *  cancels the running prompt. */
export function agentJoinsTurn(
  agent: string | null | undefined,
  registered?: { capabilities: { steering: string } }
): boolean {
  return (
    isAgentSessionHandleProvider(agent) &&
    (registered === undefined || registered.capabilities.steering === 'inject')
  )
}

/** Take the messages queued on a pending creation, before its draft and staged files move to the chat. */
export function capturePendingCreationQueuedChatMessages(
  sourceScope: string,
  pending:
    | (Pick<PendingWorktreeCreation, 'heldChatAttachments' | 'queuedChatMessages'> & {
        request?: Pick<PendingWorktreeCreation['request'], 'agent'>
      })
    | undefined
): PendingCreationQueuedChatDelivery {
  const messages = pending?.queuedChatMessages ?? []
  const inputs = messages.map((message): QueuedInput => {
    const attachments = sendAttachments(message.attachments ?? [])
    return {
      id: message.id,
      text: message.text,
      attachments,
      skills: message.skills,
      pickedAudio: message.pickedAudio,
      codexAudio: pending?.request?.agent === 'codex' && Boolean(message.pickedAudio?.length),
      files: captureNativeChatStagedInput(
        sourceScope,
        { text: message.text, attachments },
        message.pickedAudio ?? []
      )
    }
  })
  const delivery: PendingCreationQueuedChatDelivery = {
    heldAttachments: pending?.heldChatAttachments && sendAttachments(pending.heldChatAttachments),
    deliverToTab: (tabId, firstMessage) => {
      if (tabId === null) {
        // No chat opened: the pending creation keeps the messages and their files for Retry.
        return Promise.resolve(false)
      }
      const state = useAppStore.getState()
      const tab = state.getTab(tabId)
      if (tab?.contentType !== 'agent-session' || inputs.length === 0) {
        delivery.release()
        if (tab?.contentType !== 'agent-session') {
          return Promise.resolve(false)
        }
        return (
          firstMessage?.then(
            ({ delivered }) => delivered,
            () => false
          ) ?? Promise.resolve(true)
        )
      }
      const target = structuredAgentSessionTargetForTab(state, tab)
      // The tab's own host, not the active route: the same workspace id can be open on two hosts.
      const executionHostId =
        tab.executionHostId ?? getStructuredAgentSessionLaunchOwner(tab.entityId)
      const draftClaim = captureNativeChatComposerSubmission(
        structuredAgentSessionDraftScopeKey(tab.entityId),
        executionHostId ? { workspaceId: tab.worktreeId, executionHostId } : undefined
      )
      return delivery
        .deliver({
          sessionId: tab.entityId,
          target: target ?? { kind: 'local' },
          joinsTurn: agentJoinsTurn(
            pending?.request?.agent,
            executionHostId
              ? readHostStructuredAgents(executionHostId, readRuntimeStatuses())?.find(
                  (row) => row.agent === pending?.request?.agent
                )
              : undefined
          ),
          // A chat with no reachable host sends nothing: its composer keeps the messages.
          firstMessage: !target
            ? Promise.resolve(false)
            : (firstMessage?.then(({ delivered }) => delivered) ?? Promise.resolve(true)),
          isLive: () => useAppStore.getState().getTab(tab.id) !== null,
          draftClaim
        })
        .catch((error: unknown) => {
          console.error('worktree create: queued messages were not delivered', error)
          return false
        })
    },
    release: () => inputs.forEach((input) => input.files.release()),
    deliver: async ({ sessionId, target, joinsTurn, firstMessage, isLive, draftClaim }) => {
      const handBack = (rest: readonly QueuedInput[]): void => {
        if (draftClaim && !draftClaim.draft) {
          // Its workspace was removed meanwhile, drafts included: writing now would bring one back.
          return
        }
        for (const input of rest) {
          try {
            const body = structuredAgentSessionSendBody(input.text, input.attachments, input.skills)
            returnMessageToComposer(
              structuredAgentSessionDraftScopeKey(sessionId),
              `queued-${input.id}`,
              body.blocks,
              input.attachments.map((attachment) => attachment.connectionId ?? null),
              undefined,
              body.skills,
              { independent: input.codexAudio },
              draftClaim?.draft?.owner,
              input.pickedAudio
            )
          } catch (error) {
            console.error('worktree create: a queued message could not be returned', error)
          }
        }
      }
      try {
        if (inputs.length === 0) {
          return true
        }
        const first = await firstMessage.catch(() => false)
        if (!isLive()) {
          // A started chat closed with unsent input keeps it in its draft; a cancelled launch drops all.
          if (first) {
            handBack(inputs)
          }
          return false
        }
        if (!first) {
          handBack(inputs)
          return false
        }
        // Written before the agent started, they belong to its opening turn: a plain send joins that
        // turn now. An agent that would cancel its turn for it gets them queued behind it instead;
        // older hosts reject the queue request, and there each goes as a plain follow-up.
        const queues =
          !joinsTurn &&
          (await structuredAgentSessionHostSupports(
            target,
            AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY
          ).catch(() => false))
        for (const [index, input] of inputs.entries()) {
          // A send that throws (too many skills) must not strand the messages behind it.
          const sent = await sendWhenSlotFree(input, { sessionId, target, queues, isLive }).catch(
            (error: unknown) => {
              console.error('worktree create: a queued message could not be sent', error)
              return null
            }
          )
          if (sent === 'closed') {
            handBack(inputs.slice(index))
            return false
          }
          const outcome = sent === null ? null : await sent.outcome
          if (outcome === 'dropped') {
            return false
          }
          if (outcome !== 'recorded') {
            // A returned send already put its own message back; one never sent goes back here.
            handBack(inputs.slice(sent === null ? index : index + 1))
            return false
          }
        }
        return true
      } finally {
        // Whatever came back is the composer's now; a lease kept here would pin its files.
        delivery.release()
        if (draftClaim) {
          releaseNativeChatComposerSubmission(draftClaim.scopeKey, draftClaim)
        }
      }
    }
  }
  return delivery
}

/** The chat has one send slot; wait out whatever holds it rather than dropping the message. */
async function sendWhenSlotFree(
  input: QueuedInput,
  chat: { sessionId: string; target: RuntimeClientTarget; queues: boolean; isLive: () => boolean }
): Promise<ReturnType<typeof sendStructuredAgentSessionMessage> | 'closed'> {
  const runtimeEnvironmentId = chat.target.kind === 'environment' ? chat.target.environmentId : null
  const outgoing = runtimeEnvironmentId ? input : input.files.localInput(input)
  const prepareAttachments: StructuredAgentSessionAttachmentPreparation = (
    message,
    _isCurrent,
    controls
  ) =>
    input.files.prepare(
      { ...message, text: input.text },
      { sessionId: chat.sessionId, runtimeEnvironmentId },
      { ...controls, codexAudio: input.codexAudio }
    )
  prepareAttachments.committedAudio = input.files.committedAudio
  prepareAttachments.pickedAudio = outgoing.pickedAudio
  const deadline = Date.now() + STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS
  for (;;) {
    if (!chat.isLive()) {
      return 'closed'
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId: chat.sessionId,
      target: chat.target,
      text: outgoing.text,
      attachments: input.attachments,
      ...(input.skills?.length ? { skills: input.skills } : {}),
      ...(chat.queues ? { delivery: 'queue-if-active' as const } : {}),
      // Files dropped before the chat existed upload to its host first.
      ...(runtimeEnvironmentId || input.pickedAudio?.length ? { prepareAttachments } : {})
    })
    if (sent || Date.now() >= deadline) {
      return sent
    }
    await new Promise((resolve) => setTimeout(resolve, SLOT_POLL_MS))
  }
}
