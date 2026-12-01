import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { JournalForkInstall } from '../../agent-session-journal/journal-fork-stages'
import { CommandReceiptExistsError } from '../../agent-session-journal/writing/command-receipt-transaction'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { openingMessageOptions } from '../options/structured-agent-session-execution-options'
import { observedReceipt } from '../operations/structured-agent-session-operation-settlement'
import {
  openingMessageReceipt,
  openingMessageReceiptRefusal
} from '../operations/structured-agent-session-command-receipt'
import {
  performSend,
  type AgentSessionTurnContext
} from '../operations/structured-agent-session-turns'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import type { ClaudeAdoption } from './structured-agent-session-claude-adoption'
import type { StructuredAgentSessionCreateOptions } from './structured-agent-session-create-options'

export async function sendFoundingOpening(
  context: StructuredAgentSessionAttachContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionAttachParams,
  input: {
    first: NonNullable<StructuredAgentSessionCreateOptions['firstMessage']>
    record: AgentSessionRecord
    journal: SqlAgentSessionJournal
    installation: JournalForkInstall | undefined
    request: Parameters<typeof openingMessageReceipt>[1]
    openingAdoption: ClaudeAdoption | null
  }
) {
  const { first, record, journal, installation, request, openingAdoption } = input
  const { deps } = context
  const { store } = deps
  const { sessionId } = params.envelope
  const fence = record.lease.runtimeFence
  const send = (adoptedReplacement?: AgentSessionTurnContext['adoptedReplacement']) =>
    performSend(
      {
        sessionId,
        forkInstall: installation,
        adoptedReplacement,
        journal,
        fence,
        adapter: deps.adapter,
        agents: deps.agents,
        agent: params.agent,
        logger: deps.logger,
        resolvedBy: caller.callerKey,
        persistedOptions: record.options,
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
        ...(first.selection === undefined ? openingMessageOptions(record.options) : {})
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
  if (params.fork) {
    return params.fork.withAdmission(() => send())
  }
  const adopted = await openingAdoption?.apply(journal, (encodedItems, adoptedHistory) =>
    send({ items: [], encodedItems, adoptedHistory })
  )
  return adopted ?? send()
}
