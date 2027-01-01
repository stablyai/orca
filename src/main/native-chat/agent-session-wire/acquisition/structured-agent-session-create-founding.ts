import type { StructuredAgentSessionCreateOptions } from './structured-agent-session-create-options'
import { settleOpeningThenRegister } from './structured-agent-session-opening-withdrawal'
import {
  openingMessageReceipt,
  openingMessageReceiptRefusal
} from '../operations/structured-agent-session-command-receipt'

import { CommandReceiptExistsError } from '../../agent-session-journal/writing/command-receipt-transaction'

import { readForkHydration } from './agent-session-fork-founding'

import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'

import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'

import { isAgentSessionCreateAdmissionRefusal } from '../../../../shared/agent-session/failures/agent-session-definitive-refusal'

import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'

import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'

import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'

import { journalOpenRefusalError } from '../../agent-session-journal/replay/journal-open-failure'

import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'

import { reserveRequestFor, type AgentSessionAttachParams } from './structured-agent-session-attach'

import { openStructuredAgentSessionConversationJournal } from '../host/structured-agent-session-conversation-open'

import {
  prepareCreateTranscript,
  importAdoptedTranscript
} from './structured-agent-session-adopted-import'

import { pinnedAgentSessionLaunchArgs } from './structured-agent-session-launch-env'

import {
  adapterSupportsCreateIfDeclared,
  hostCanStartRecord
} from '../providers/structured-agent-session-provider-support'

import { assertChatTakesSend } from '../termination/structured-agent-session-update-admission'
import { holdClosedStructuredAgentSessionSends } from '../delivery/structured-agent-session-queued-pause'
import { performSend } from '../operations/structured-agent-session-turns'

import { observedReceipt } from '../operations/structured-agent-session-operation-settlement'

import { resolveAgentSessionReplayOutcome } from '../operations/structured-agent-session-replay-outcome'

import { openingMessageOptions } from '../options/structured-agent-session-execution-options'
import { copyForkedChatScratch } from '../../conversation-files/native-chat-scratch-folder-copy'

/** Everything up to the save went well; what was staged is dropped like any cut import's. */
export class ChatMoveTrialPassed extends Error {}

function assertMoveFoundsNewChat(
  params: AgentSessionAttachParams,
  exists: boolean,
  options: StructuredAgentSessionCreateOptions
): void {
  if (params.move && (exists || params.adopt || params.fork || options.firstMessage)) {
    throw new Error('chat_move_invalid_create')
  }
}

export async function foundConversation(
  context: StructuredAgentSessionAttachContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionAttachParams,
  options: StructuredAgentSessionCreateOptions
): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  const { callerKey } = caller
  const { deps } = context
  const { store } = deps
  const sessionId = params.envelope.sessionId
  const prior = store.getRecord(sessionId)
  assertMoveFoundsNewChat(params, prior !== null, options)
  if (params.envelope.expectedRuntimeFence !== null || params.agent !== params.provider) {
    return {
      ok: false,
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'requestMalformed' },
        'The create request is malformed.'
      )
    }
  }
  if (
    prior
      ? !hostCanStartRecord(deps, prior)
      : !deps.agents.definition(params.agent) ||
        !adapterSupportsCreateIfDeclared(deps.adapter, params.location, params.agent)
  ) {
    return {
      ok: false,
      refusal: refuse(
        'structured_agent_session_unsupported',
        { reason: 'hostUnsupported' },
        'This execution host cannot create the requested chat.'
      )
    }
  }
  // Pinned when the host named a folder (an adopted sub-folder conversation) or the workspace floats.
  const launchDirectory = prior
    ? undefined
    : (options.hostLaunchDirectory ??
      (isFloatingWorkspaceId(params.location.workspaceId)
        ? await deps.resolveWorkspacePath?.(params.location.workspaceId)
        : undefined))
  if (!prior && isFloatingWorkspaceId(params.location.workspaceId) && !launchDirectory) {
    throw new Error('floating_agent_session_launch_directory_unavailable')
  }
  const request = reserveRequestFor({
    sessionId,
    params,
    models: prior ? undefined : options.catalogModels,
    userConversationName: options.userConversationName,
    callerKey,
    fingerprint: params.envelope.payloadFingerprint,
    now: context.now(),
    authority: {
      ...(launchDirectory ? { launchDirectory } : {}),
      spawnToken: () => {
        throw new Error('founding_must_not_reserve_a_spawn')
      },
      claimKeyId: deps.claimKeyId,
      handoffOperationId: null,
      probe: { outcome: 'pid-absent' },
      ...(await pinnedAgentSessionLaunchArgs(deps.resolveLaunchArgs, params))
    }
  })
  const candidate = store.founding.prepare(request)
  if (!hostCanStartRecord(deps, candidate.record)) {
    return {
      ok: false,
      refusal: refuse(
        'structured_agent_session_unsupported',
        { reason: 'hostUnsupported' },
        'This execution host cannot create the requested structured agent session.'
      )
    }
  }
  const replayed = candidate.disposition === 'replayed'
  if (replayed && candidate.operationRow.outcome.status !== 'succeeded') {
    const replay = resolveAgentSessionReplayOutcome({
      operationId: params.envelope.clientOperationId,
      outcome: candidate.operationRow.outcome,
      reconstruct: () => null
    })
    return {
      ok: false,
      refusal:
        replay.decision === 'refuse'
          ? replay.refusal
          : refuse(
              'agent_session_operation_unknown',
              { reason: 'outcomeUnknown' },
              'The create outcome is unknown.'
            )
    }
  }
  const prepared: Awaited<ReturnType<typeof prepareCreateTranscript>> = replayed
    ? { ok: true as const, items: null }
    : await prepareCreateTranscript(context, params)
  if (!prepared.ok) {
    const { refusal } = prepared
    return {
      ok: false,
      refusal: isAgentSessionCreateAdmissionRefusal(refusal)
        ? { ...refusal, createAttemptRefusedBeforeCommit: true }
        : refusal
    }
  }
  request.conversationName ??= prepared.conversationName
  if (!replayed) {
    await params.fork?.revalidate()
  }
  const existing = context.sessions.get(sessionId)
  const opened = existing
    ? { session: existing }
    : await openStructuredAgentSessionConversationJournal(
        deps,
        agentSessionConversationView(candidate.record)
      ).catch((error: unknown) => {
        deps.logger.warn('opening the journal of a new chat failed', {
          scope: 'create-journal-open',
          sessionId,
          error
        })
        throw journalOpenRefusalError(error)
      })
  const { session } = opened
  const fence = candidate.record.lease.runtimeFence
  let committed = replayed
  // The caller's last word on the opening message, then the chat joins the host; nothing delivers
  // before that, and a withdrawal that fails leaves the chat closed and unregistered.
  const keep = () => existing || context.sessions.set(sessionId, session)
  const unsaved = () => (committed = false)
  const founding = agentSessionConversationView(candidate.record)
  const register = async () => {
    // A pause that landed since the send: the message waits as a card in the new chat's queue.
    const kept =
      replayed ||
      !options.firstMessage ||
      !deps.chatPaused?.(sessionId, founding) ||
      (await holdClosedStructuredAgentSessionSends(deps, sessionId, session.journal, {
        mark: 'always'
      }))
    // One that could not be kept waiting is withdrawn, so it never runs while paused.
    const opening = kept ? options : { ...options, beforeDelivery: () => false }
    await settleOpeningThenRegister(session.journal, replayed ? {} : opening, fence, unsaved, keep)
  }
  let installation: Awaited<ReturnType<typeof importAdoptedTranscript>>
  try {
    if (!replayed) {
      installation = params.move
        ? await session.journal.stageMove(params.move, {
            fence,
            operationId: params.envelope.clientOperationId,
            fingerprint: params.envelope.payloadFingerprint
          })
        : await importAdoptedTranscript(
            params,
            { journal: session.journal, unconfirmedClientMessageIds: [] },
            candidate.record,
            prepared.items,
            { uncommittedCreate: true }
          )
      if (params.move?.trial) {
        throw new ChatMoveTrialPassed()
      }
      await params.fork?.revalidate()
      const first = options.firstMessage
      if (first) {
        await options.beforeFirstMessage?.()
        const send = () => {
          assertChatTakesSend(context, sessionId, true, founding)
          return performSend(
            {
              sessionId,
              forkInstall: installation,
              journal: session.journal,
              fence,
              adapter: deps.adapter,
              agents: deps.agents,
              agent: params.agent,
              logger: deps.logger,
              resolvedBy: callerKey,
              persistedOptions: candidate.record.options,
              persistOptions: async () => {},
              publish: () => {},
              operationReceipt: observedReceipt(
                store,
                openingMessageReceipt(store, request, first.clientMessageId)
              ),
              now: context.now
            },
            {
              ...first,
              payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, first.body),
              ...(callerKey.startsWith('bot:')
                ? { origin: 'host' as const }
                : { origin: 'client' as const, source: { kind: 'user' as const } }),
              ...(first.selection === undefined
                ? openingMessageOptions(candidate.record.options)
                : {})
            },
            caller.userClient,
            caller.telemetryOwnerKey
          ).catch((error: unknown) => {
            if (!(error instanceof CommandReceiptExistsError)) {
              throw error
            }
            return {
              ok: false as const,
              refusal: openingMessageReceiptRefusal(error, first.clientMessageId, params.envelope)
            }
          })
        }
        const sent = await (params.fork ? params.fork.withAdmission(send) : send())
        if (!sent.ok) {
          return sent
        }
      } else if (installation) {
        const preparedFork = installation
        const install = () =>
          session.journal.write({ kind: 'fork-install' }, () => ({
            receipt: store.founding.receipt(request),
            forkInstall: preparedFork
          }))
        await (params.fork ? params.fork.withAdmission(install) : install())
      } else {
        await store.founding.commit(request)
      }
      committed = true
      await copyForkedChatScratch(deps, params.fork, sessionId)
    }
    try {
      await options.publishTab?.()
    } catch (error) {
      deps.logger.warn('publishing the tab of a created chat failed', {
        scope: 'create-tab-publication',
        sessionId,
        error
      })
      await register()
      return {
        ok: false,
        refusal: refuse(
          'agent_session_operation_unknown',
          { reason: 'tabUnconfirmed' },
          'The chat may have been created, but its tab could not be confirmed.'
        )
      }
    }
    await register()
    context.publishStatus(sessionId)
    const tabId = store.getSessionTabId(sessionId)
    const [cursor, firstMessage] = await Promise.all([
      session.journal.reads.cursor(),
      options.firstMessage && session.journal.reads.submission(options.firstMessage.clientMessageId)
    ])
    const result = {
      ok: true as const,
      replayed,
      fence,
      cursor,
      value: {
        sessionId,
        fence,
        page: await readForkHydration(session.journal, fence, store, sessionId),
        unconfirmedClientMessageIds: [],
        ...(firstMessage ? { firstMessage } : {}),
        ...(tabId ? { tabId } : {})
      }
    }
    context.wakeDelivery?.(sessionId)
    return result
  } finally {
    await params.fork?.prepared.close()
    if (!committed && installation) {
      await session.journal.abortFork(installation)
    }
    if (!committed && !existing) {
      await session.journal.close()
    }
  }
}
