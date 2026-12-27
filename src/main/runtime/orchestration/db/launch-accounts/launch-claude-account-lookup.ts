import { AgentLaunchSessionAlreadyExistsError } from '#shared/agent-launch/contracts/agent-launch-session-already-exists'
import { createChatOrcaSessionIdResolver } from '../../addressing/session-lineage/canonical-orca-session-id'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { LaunchClaudeAccountStore } from './launch-claude-account-store'

type LaunchAccountStore = Pick<
  LaunchClaudeAccountStore,
  'getLaunchClaudeAccount' | 'recordLaunchClaudeAccount' | 'deleteLaunchClaudeAccount'
>
type LaunchAccountDb = { launchClaudeAccounts: LaunchAccountStore }

/** The account chat `sessionId` was started on, read by its /clear root so a cleared chat keeps it. */
export function launchClaudeAccountOf(
  db: { launchClaudeAccounts: Pick<LaunchAccountStore, 'getLaunchClaudeAccount'> } | null,
  sessionId: string
): string | null {
  if (!db) {
    return null
  }
  return db.launchClaudeAccounts.getLaunchClaudeAccount(
    createChatOrcaSessionIdResolver()(sessionId)
  )
}

/** Creates of a chat id in progress on this host: the account they bind (null for none), how many
 *  are running, whether one recorded a binding, whether one committed the chat, and the binding
 *  step they share (null until a create with a db runs it): true once the chat is bound. */
type CreateInProgress = {
  accountId: string | null
  count: number
  recorded: boolean
  committed: boolean
  prepared: Promise<boolean> | null
}
const creating = new Map<string, CreateInProgress>()

function chatExists(sessionId: string): boolean {
  const record = getStructuredAgentSessionHost()?.deps.store.selectWritableRecord(sessionId)
  return Boolean(record && record.kind !== 'missing')
}

const UNBOUND_MESSAGE = 'The chat could not be started on its Claude account. Try again.'

/** Runs `create` for chat `sessionId` started on `accountId` (or on none). The session host is
 *  installed first, and a new chat is bound before `create` resolves its account home or launches,
 *  so the chat is founded, launched and relaunched on that account; a chat that already exists
 *  keeps its own. A host or store failure binds nothing, and `create` then refuses through its own
 *  refusal handling when it calls `assertBound`. While a create of the id is in progress, one
 *  naming another account is refused, so a launch never reads an account its own create did not
 *  ask for; a retry naming the same account joins it. Creates of an id share one binding step, run
 *  by those with a `db`; a create without one waits for it. A `plain` create (agentSession.create
 *  or ensure, which never calls `assertBound`) is held off like any other, but may still reach a
 *  chat that already exists, which no launch can rebind; a host that cannot install answers it
 *  with its own failure. When the last create of the id ends, a binding it recorded is removed unless one
 *  committed the chat or the chat's record exists, whatever the creates answered.
 *  A create naming no account clears a binding a crash left behind. */
export async function createWithLaunchClaudeAccount<T extends { ok: boolean }>(input: {
  db: LaunchAccountDb | null
  sessionId: string
  accountId: string | undefined
  /** Installs the session host, whose store says whether the chat already exists. */
  ensureHost: () => Promise<unknown>
  create: (assertBound: () => void) => Promise<T>
  exists?: (sessionId: string) => boolean
  /** The create never calls `assertBound`: it is refused here instead of founding a chat unbound. */
  plain?: boolean
}): Promise<T> {
  const { db, sessionId } = input
  const accountId = input.accountId ?? null
  const exists = input.exists ?? chatExists
  // A host that cannot install refuses with its own reason, never as a chat still starting.
  const reachesExistingChat = async (): Promise<boolean> => {
    await input.ensureHost()
    return exists(sessionId)
  }
  const running = creating.get(sessionId)
  if (running && running.accountId !== accountId) {
    if (input.plain && (await reachesExistingChat())) {
      return input.create(() => {})
    }
    throw new AgentLaunchSessionAlreadyExistsError()
  }
  const entry: CreateInProgress = running ?? {
    accountId,
    count: 0,
    recorded: false,
    committed: false,
    prepared: null
  }
  entry.count += 1
  creating.set(sessionId, entry)
  try {
    if (db) {
      // Set before any await, so a create joining meanwhile waits for it; one that failed is tried
      // again, and one that succeeded is reused.
      const earlier = entry.prepared
      entry.prepared = (async () =>
        (earlier !== null && (await earlier)) ||
        bindLaunchAccount(db, sessionId, accountId, entry, input.ensureHost, exists))()
    }
    // A create that binds nothing itself waits for one that does, so a plain create cannot found
    // the chat before a crash-left binding is cleared; without a binding step, only an
    // account-less create is bound.
    const bound = entry.prepared ? await entry.prepared : !accountId
    if (input.plain && !bound && !(await reachesExistingChat())) {
      // The host installed on this try, so the binding step can run now; refuse only if it fails.
      const rebound =
        db && (await bindLaunchAccount(db, sessionId, accountId, entry, input.ensureHost, exists))
      if (!rebound) {
        throw new AgentLaunchSessionAlreadyExistsError()
      }
    }
    const result = await input.create(() => {
      if (!bound) {
        throw new Error(UNBOUND_MESSAGE)
      }
    })
    entry.committed ||= result.ok
    return result
  } finally {
    entry.count -= 1
    if (entry.count === 0) {
      creating.delete(sessionId)
      // A refused create can still leave its chat's record (an eager start reserves it before
      // Claude starts), and that record was founded on this account, so it keeps the binding.
      const gone = !entry.committed && !exists(sessionId)
      if (db && entry.recorded && gone) {
        db.launchClaudeAccounts.deleteLaunchClaudeAccount(sessionId)
      }
    }
  }
}

/** Installs the host, then binds a chat that does not exist yet to `accountId`, or clears a binding
 *  a crash left when it names none. False on a host or store failure: the create then installs
 *  the host again and refuses with its own reason. */
async function bindLaunchAccount(
  db: LaunchAccountDb,
  sessionId: string,
  accountId: string | null,
  entry: CreateInProgress,
  ensureHost: () => Promise<unknown>,
  exists: (sessionId: string) => boolean
): Promise<boolean> {
  try {
    await ensureHost()
    if (!exists(sessionId)) {
      if (accountId) {
        db.launchClaudeAccounts.recordLaunchClaudeAccount(sessionId, accountId)
        entry.recorded = true
      } else if (db.launchClaudeAccounts.getLaunchClaudeAccount(sessionId) !== null) {
        // Read first: a new chat almost never has a binding, and a write here can wait on, and
        // fail behind, another connection's lock.
        db.launchClaudeAccounts.deleteLaunchClaudeAccount(sessionId)
      }
    }
    return true
  } catch {
    return false
  }
}

type LaunchAccountRuntime = {
  getOrchestrationDb(): LaunchAccountDb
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
