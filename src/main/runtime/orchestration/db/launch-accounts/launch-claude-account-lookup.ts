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

/** Creates of a chat id in progress on this host, and the account they bind (null for none). */
const creating = new Map<string, { accountId: string | null; count: number }>()

function chatExists(sessionId: string): boolean {
  const record = getStructuredAgentSessionHost()?.deps.store.selectWritableRecord(sessionId)
  return Boolean(record && record.kind !== 'missing')
}

/** Runs `create` for chat `sessionId` started on `accountId` (or on none). A new chat is bound
 *  before it first launches, so its first launch and every relaunch run there; a chat that already
 *  exists keeps its account. While a create of the id is in progress, one naming another account
 *  is refused, so a launch never reads an account its own create did not ask for; a retry naming
 *  the same account joins it. A binding no chat was committed for is removed when the last create
 *  of the id ends, and a create naming no account clears one a crash left behind. */
export async function createWithLaunchClaudeAccount<T extends { ok: boolean }>(input: {
  db: Pick<LaunchAccountStore, 'recordLaunchClaudeAccount' | 'deleteLaunchClaudeAccount'>
  sessionId: string
  accountId: string | undefined
  /** Installs the session host, whose store says whether the chat already exists. */
  ensureHost: () => Promise<unknown>
  create: () => Promise<T>
  exists?: (sessionId: string) => boolean
}): Promise<T> {
  const { db, sessionId } = input
  const accountId = input.accountId ?? null
  const exists = input.exists ?? chatExists
  const running = creating.get(sessionId)
  if (running && running.accountId !== accountId) {
    throw new AgentLaunchSessionAlreadyExistsError()
  }
  creating.set(sessionId, { accountId, count: (running?.count ?? 0) + 1 })
  try {
    await input.ensureHost()
    if (!exists(sessionId)) {
      if (accountId) {
        db.recordLaunchClaudeAccount(sessionId, accountId)
      } else if (!running) {
        db.deleteLaunchClaudeAccount(sessionId)
      }
    }
    return await input.create()
  } finally {
    const left = creating.get(sessionId)
    if (left && left.count > 1) {
      creating.set(sessionId, { ...left, count: left.count - 1 })
    } else {
      creating.delete(sessionId)
      if (accountId && !exists(sessionId)) {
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
  create: () => Promise<T>,
  callerNamed = false
): Promise<T> {
  if (!accountId && !callerNamed) {
    return create()
  }
  return createWithLaunchClaudeAccount({
    db: runtime.getOrchestrationDb(),
    sessionId,
    accountId,
    ensureHost: () => runtime.ensureStructuredAgentSessionHost(),
    create
  })
}
