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

import {
  pinnedAgentSessionLaunchArgs,
  pinnedAgentSessionLaunchEnv
} from './structured-agent-session-launch-env'

import {
  adapterSupportsCreateIfDeclared,
  hostCanStartRecord
} from '../providers/structured-agent-session-provider-support'

import { performSend } from '../operations/structured-agent-session-turns'

import { observedReceipt } from '../operations/structured-agent-session-operation-settlement'

import { resolveAgentSessionReplayOutcome } from '../operations/structured-agent-session-replay-outcome'

import { openingMessageOptions } from '../options/structured-agent-session-execution-options'
import { copyForkedChatScratch } from '../../conversation-files/native-chat-scratch-folder-copy'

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
  const floating = isFloatingWorkspaceId(params.location.workspaceId)
  const launchDirectory = prior
    ? undefined
    : (options.hostLaunchDirectory ??
      (floating ? await deps.resolveWorkspacePath?.(params.location.workspaceId) : undefined))
  if (!prior && floating && !launchDirectory) {
    throw new Error('floating_agent_session_launch_directory_unavailable')
  }
  options.assertActive?.()
  const now = context.now()
  const launchArgs = await pinnedAgentSessionLaunchArgs(deps.resolveLaunchArgs, params)
  options.assertActive?.()
  const launchEnv = await pinnedAgentSessionLaunchEnv(deps.resolveLaunchEnv, params)
  const request = reserveRequestFor({
    sessionId,
    params,
    models: prior ? undefined : options.catalogModels,
    userConversationName: options.userConversationName,
    callerKey,
    fingerprint: params.envelope.payloadFingerprint,
    now,
    authority: {
      ...(launchDirectory ? { launchDirectory } : {}),
      spawnToken: () => {
        throw new Error('founding_must_not_reserve_a_spawn')
      },
      claimKeyId: deps.claimKeyId,
      handoffOperationId: null,
      probe: { outcome: 'pid-absent' },
      ...launchArgs,
      ...launchEnv
    }
  })
  // The opening write can outlast a plugin's approval. Only publication makes its tab restorable.
  request.deferTabPublication = options.assertActive ? true : undefined
  options.assertActive?.()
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
  const prepared = replayed
    ? { ok: true as const, items: null }
    : await prepareCreateTranscript(context, params)
  if (!prepared.ok) {
    return {
      ok: false,
      refusal: isAgentSessionCreateAdmissionRefusal(prepared.refusal)
        ? { ...prepared.refusal, createAttemptRefusedBeforeCommit: true }
        : prepared.refusal
    }
  }
  if (!replayed && params.fork) {
    await params.fork.revalidate()
  }
  options.assertActive?.()
  const existing = context.sessions.get(sessionId)
  const { session } = existing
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
  const fence = candidate.record.lease.runtimeFence
  let committed = replayed
  // The caller's last word on the opening message, then the chat joins the host; nothing delivers
  // before that, and a withdrawal that fails leaves the chat closed and unregistered.
  const keep = () => existing || context.sessions.set(sessionId, session)
  const unsaved = () => (committed = false)
  const register = (admission = options) =>
    settleOpeningThenRegister(session.journal, replayed ? {} : admission, fence, unsaved, keep)
  let installation: Awaited<ReturnType<typeof importAdoptedTranscript>>
  try {
    options.assertActive?.()
    if (!replayed) {
      installation = await importAdoptedTranscript(
        params,
        { journal: session.journal, unconfirmedClientMessageIds: [] },
        candidate.record,
        prepared.items,
        { uncommittedCreate: true }
      )
      await params.fork?.revalidate()
      const first = options.firstMessage
      if (first) {
        await options.beforeFirstMessage?.()
        options.assertActive?.()
        const send = () =>
          performSend(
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
              origin: 'client',
              source: { kind: 'user' },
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
        const sent = await (params.fork ? params.fork.withAdmission(send) : send())
        if (!sent.ok) {
          return sent
        }
      } else {
        options.assertActive?.()
        if (params.fork && installation) {
          const preparedFork = installation
          await params.fork.withAdmission(() =>
            session.journal.write({ kind: 'fork-install' }, () => ({
              receipt: store.founding.receipt(request),
              forkInstall: preparedFork
            }))
          )
        } else {
          await store.founding.commit(request)
        }
      }
      committed = true
      await copyForkedChatScratch(deps, params.fork, sessionId)
    }
    try {
      options.assertActive?.()
      await options.publishTab?.()
    } catch (error) {
      await register(options.assertActive ? { ...options, beforeDelivery: () => false } : options)
      options.assertActive?.()
      deps.logger.warn('publishing the tab of a created chat failed', {
        scope: 'create-tab-publication',
        sessionId,
        error
      })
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
    const value = {
      sessionId,
      fence,
      page: await readForkHydration(session.journal, fence, store, sessionId),
      unconfirmedClientMessageIds: [],
      ...(firstMessage ? { firstMessage } : {}),
      ...(tabId ? { tabId } : {})
    }
    context.wakeDelivery?.(sessionId)
    return { ok: true, replayed, fence, cursor, value }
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
