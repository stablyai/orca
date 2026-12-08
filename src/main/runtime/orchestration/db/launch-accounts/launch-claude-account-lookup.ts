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
 *  are running, whether one recorded a binding, and whether one committed the chat. */
type CreateInProgress = {
  accountId: string | null
  count: number
  recorded: boolean
  committed: boolean
}
const creating = new Map<string, CreateInProgress>()

function chatExists(sessionId: string): boolean {
  const record = getStructuredAgentSessionHost()?.deps.store.selectWritableRecord(sessionId)
  return Boolean(record && record.kind !== 'missing')
}

/** Runs `create` for chat `sessionId` started on `accountId` (or on none). `create` calls `bind`
 *  once its session host is installed, inside its own refusal handling: a new chat is then bound
 *  before it first launches, so its first launch and every relaunch run there, and a chat that
 *  already exists keeps its account. While a create of the id is in progress, one naming another
 *  account is refused, so a launch never reads an account its own create did not ask for; a retry
 *  naming the same account joins it. When the last create of the id ends, a binding it recorded is
 *  removed unless one committed the chat: always after a refusal, which proves this create made
 *  nothing, and after a throw only when no chat exists. A create naming no account clears a
 *  binding a crash left behind. With no `db` the create only takes part in the refusal. */
export async function createWithLaunchClaudeAccount<T extends { ok: boolean }>(input: {
  db: Pick<LaunchAccountStore, 'recordLaunchClaudeAccount' | 'deleteLaunchClaudeAccount'> | null
  sessionId: string
  accountId: string | undefined
  create: (bind: () => void) => Promise<T>
  exists?: (sessionId: string) => boolean
}): Promise<T> {
  const { db, sessionId } = input
  const accountId = input.accountId ?? null
  const exists = input.exists ?? chatExists
  const running = creating.get(sessionId)
  if (running && running.accountId !== accountId) {
    throw new AgentLaunchSessionAlreadyExistsError()
  }
  const entry = running ?? { accountId, count: 0, recorded: false, committed: false }
  entry.count += 1
  creating.set(sessionId, entry)
  const bind = (): void => {
    if (!db || exists(sessionId)) {
      return
    }
    if (accountId) {
      db.recordLaunchClaudeAccount(sessionId, accountId)
      entry.recorded = true
    } else if (!running) {
      db.deleteLaunchClaudeAccount(sessionId)
    }
  }
  let refused = false
  try {
    const result = await input.create(bind)
    entry.committed ||= result.ok
    refused = !result.ok
    return result
  } finally {
    entry.count -= 1
    if (entry.count === 0) {
      creating.delete(sessionId)
      if (db && entry.recorded && !entry.committed && (refused || !exists(sessionId))) {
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
}

/** `create` through createWithLaunchClaudeAccount when it names an account or a caller-named id;
 *  a minted id is new, so its create needs no binding step. */
export function withLaunchAccount<T extends { ok: boolean }>(
  runtime: LaunchAccountRuntime,
  sessionId: string,
  accountId: string | undefined,
  create: (bind: () => void) => Promise<T>,
  callerNamed = false
): Promise<T> {
  if (!accountId && !callerNamed) {
    return create(() => {})
  }
  return createWithLaunchClaudeAccount({
    db: runtime.getOrchestrationDb(),
    sessionId,
    accountId,
    create
  })
}
