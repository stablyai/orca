import { AgentLaunchSessionAlreadyExistsError } from '../../../../../shared/agent-launch/contracts/agent-launch-session-already-exists'
import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

type LaunchAccountStore = {
  getLaunchClaudeAccount(sessionId: string): string | null
  recordLaunchClaudeAccount(sessionId: string, accountId: string): void
  deleteLaunchClaudeAccount(sessionId: string): void
}

/** The account chat `sessionId` was started on, read by its /clear root so a cleared chat keeps it. */
export function launchClaudeAccountOf(
  db: Pick<LaunchAccountStore, 'getLaunchClaudeAccount'> | null,
  sessionId: string
): string | null {
  if (!db) {
    return null
  }
  return db.getLaunchClaudeAccount(createChatOrcaSessionIdResolver()(sessionId))
}

/** Creates of a chat id in progress on this host: the account they bind (null for none), how many
 *  are running, whether one recorded a binding, whether one committed the chat, and whether one
 *  ended without saying if it did. */
type CreateInProgress = {
  accountId: string | null
  count: number
  recorded: boolean
  committed: boolean
  uncertain: boolean
}
const creating = new Map<string, CreateInProgress>()

function chatExists(sessionId: string): boolean {
  const record = getStructuredAgentSessionHost()?.deps.store.selectWritableRecord(sessionId)
  return Boolean(record && record.kind !== 'missing')
}

/** A refusal that leaves open whether the chat was made: the create committed, then its tab
 *  could not be confirmed. */
function outcomeUnknown(result: { ok: boolean }): boolean {
  const refusal: unknown = 'refusal' in result ? result.refusal : undefined
  return (
    typeof refusal === 'object' &&
    refusal !== null &&
    'code' in refusal &&
    refusal.code === 'agent_session_operation_unknown'
  )
}

const UNBOUND_MESSAGE = 'The chat could not be started on its Claude account. Try again.'

/** Runs `create` for chat `sessionId` started on `accountId` (or on none). The session host is
 *  installed first, and a new chat is bound before `create` resolves its account home or launches,
 *  so the chat is founded, launched and relaunched on that account; a chat that already exists
 *  keeps its own. A host or store failure binds nothing, and `create` then refuses through its own
 *  refusal handling when it calls `assertBound`. While a create of the id is in progress, one
 *  naming another account is refused, so a launch never reads an account its own create did not
 *  ask for; a retry naming the same account joins it. A caller with no `db` binds nothing and only
 *  takes part in that refusal; it may still reach a chat that already exists, which no launch can
 *  rebind. When the last create of the id ends, a binding it recorded is removed unless one
 *  committed the chat, and, when one ended without saying whether it did, only if no chat exists.
 *  A create naming no account clears a binding a crash left behind. */
export async function createWithLaunchClaudeAccount<T extends { ok: boolean }>(input: {
  db: Pick<LaunchAccountStore, 'recordLaunchClaudeAccount' | 'deleteLaunchClaudeAccount'> | null
  sessionId: string
  accountId: string | undefined
  /** Installs the session host, whose store says whether the chat already exists. */
  ensureHost: () => Promise<unknown>
  create: (assertBound: () => void) => Promise<T>
  exists?: (sessionId: string) => boolean
}): Promise<T> {
  const { db, sessionId } = input
  const accountId = input.accountId ?? null
  const exists = input.exists ?? chatExists
  const running = creating.get(sessionId)
  if (running && running.accountId !== accountId) {
    if (
      !db &&
      (await input.ensureHost().then(
        () => exists(sessionId),
        () => false
      ))
    ) {
      return input.create(() => {})
    }
    throw new AgentLaunchSessionAlreadyExistsError()
  }
  const entry = running ?? {
    accountId,
    count: 0,
    recorded: false,
    committed: false,
    uncertain: false
  }
  entry.count += 1
  creating.set(sessionId, entry)
  try {
    let bound = !accountId
    if (db) {
      try {
        await input.ensureHost()
        if (!exists(sessionId)) {
          if (accountId) {
            db.recordLaunchClaudeAccount(sessionId, accountId)
            entry.recorded = true
          } else if (!running) {
            db.deleteLaunchClaudeAccount(sessionId)
          }
        }
        bound = true
      } catch {
        // The create installs the host again and refuses with its own reason.
      }
    }
    const result = await input.create(() => {
      if (!bound) {
        throw new Error(UNBOUND_MESSAGE)
      }
    })
    entry.committed ||= result.ok
    entry.uncertain ||= outcomeUnknown(result)
    return result
  } catch (error) {
    entry.uncertain = true
    throw error
  } finally {
    entry.count -= 1
    if (entry.count === 0) {
      creating.delete(sessionId)
      const gone = !entry.committed && (!entry.uncertain || !exists(sessionId))
      if (db && entry.recorded && gone) {
        db.deleteLaunchClaudeAccount(sessionId)
      }
    }
  }
}

type LaunchAccountRuntime = {
  getOrchestrationDb(): Pick<
    LaunchAccountStore,
    'recordLaunchClaudeAccount' | 'deleteLaunchClaudeAccount'
  >
  ensureStructuredAgentSessionHost(): Promise<unknown>
}

/** `create` through createWithLaunchClaudeAccount when it names an account or a caller-named id;
 *  a minted id is new, so its create needs no binding step. */
export function withLaunchAccount<T extends { ok: boolean }>(
  runtime: LaunchAccountRuntime,
  sessionId: string,
  accountId: string | undefined,
  create: (assertBound: () => void) => Promise<T>,
  callerNamed = false
): Promise<T> {
  if (!accountId && !callerNamed) {
    return create(() => {})
  }
  return createWithLaunchClaudeAccount({
    db: runtime.getOrchestrationDb(),
    sessionId,
    accountId,
    ensureHost: () => runtime.ensureStructuredAgentSessionHost(),
    create
  })
}
