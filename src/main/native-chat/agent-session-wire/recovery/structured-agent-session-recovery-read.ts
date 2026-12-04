import {
  structuredSessionRecoveryOptions,
  type RecoveryContextCache
} from '../../../runtime/agent-session/lifecycle/structured-session-recovery-options'
import { withoutInheritedClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { AgentSessionJournalReads } from '../../agent-session-journal/journal-reads'
import type { ChatAccountRecovery } from '../../../../shared/agent-accounts/next-account-in-order'

type RecoverySession = {
  journal: {
    reads: Pick<AgentSessionJournalReads, 'cursor' | 'usageLimitCut'>
  }
}
type RecoveryDeps = Pick<
  StructuredAgentSessionHostDeps,
  | 'resolveLaunchEnv'
  | 'resolveWorkspacePath'
  | 'canSwitchAntigravityAccount'
  | 'usageLimitAutoContinue'
> & {
  store: Pick<StructuredAgentSessionHostDeps['store'], 'getRecord'>
}
type AccountFlight = {
  key: string
  abort: AbortController
  result: Promise<ChatAccountRecovery | undefined>
}
type RecoveryCache = RecoveryContextCache & { account?: AccountFlight }
const contexts = new WeakMap<RecoverySession, RecoveryCache>()

async function recoveryIdentity(session: RecoverySession, deps: RecoveryDeps, sessionId: string) {
  // Before the rows: a write between them moves the cursor, so a stale key never matches.
  const cursor = await session.journal.reads.cursor()
  const cut = await session.journal.reads.usageLimitCut()
  const record = deps.store.getRecord(sessionId)
  return cut && record
    ? {
        cut,
        record,
        key: JSON.stringify([
          cursor,
          cut.turnItemId,
          record.provider,
          record.providerHandleChain,
          record.accountHome,
          record.launchedAccount,
          record.launchDirectory,
          record.options?.model,
          record.location.wslDistro,
          record.lease.runtimeFence
        ])
      }
    : null
}

/** Outside send serialization, with admission from the complete journal before any locator I/O. */
export async function readStructuredSessionRecovery(
  session: RecoverySession,
  context: { deps: RecoveryDeps; conversation: (id: string) => Promise<RecoverySession> },
  sessionId: string
) {
  try {
    const deps = context.deps
    const identity = await recoveryIdentity(session, deps, sessionId)
    if (!identity) {
      contexts.get(session)?.account?.abort.abort()
      contexts.delete(session)
      return { canSwitchAccount: false }
    }
    const cache: RecoveryCache = contexts.get(session) ?? {}
    contexts.set(session, cache)
    const { cut, record, key } = identity
    const overlay = await deps.resolveLaunchEnv?.(record.provider)
    const launchEnv = {
      ...(record.provider === 'claude'
        ? withoutInheritedClaudeConfigDir(process.env)
        : process.env),
      ...overlay
    }
    const [options, canSwitchAntigravityAccount] = await Promise.all([
      structuredSessionRecoveryOptions(record, launchEnv, {
        cache,
        resolveWorkspacePath: deps.resolveWorkspacePath
      }),
      // Picking a saved account swaps the login a chat runs on; it needs no saved transcript.
      deps.canSwitchAntigravityAccount?.(record).catch((error: unknown) => {
        console.warn('Could not read whether the chat can switch accounts', error)
        return false
      })
    ])
    const readAccounts = deps.usageLimitAutoContinue?.readAccountRecovery
    while (cache.account && cache.account.key !== key) {
      const previous = cache.account
      if (key !== (await recoveryIdentity(session, deps, sessionId))?.key) {
        return { canSwitchAccount: false }
      }
      if (cache.account === previous) {
        break
      }
    }
    if (readAccounts && cache.account?.key !== key) {
      cache.account?.abort.abort()
      const abort = new AbortController()
      const result = readAccounts({
        record,
        cut,
        launchEnv,
        transcriptPath: options.transcriptPath,
        signal: abort.signal
      }).catch(() => undefined)
      const flight = { key, abort, result }
      cache.account = flight
      void result.then(() => {
        if (cache.account === flight) {
          cache.account = undefined
        }
      })
    }
    const accountRecovery = cache.account?.key === key ? await cache.account.result : undefined
    const result = {
      ...options,
      ...(canSwitchAntigravityAccount ? { canSwitchAntigravityAccount } : {}),
      ...(accountRecovery
        ? { accountRecovery: { ...accountRecovery, turnItemId: cut.turnItemId } }
        : {})
    }
    const current = await context.conversation(sessionId)
    return current === session && key === (await recoveryIdentity(session, deps, sessionId))?.key
      ? result
      : { canSwitchAccount: false }
  } catch (error: unknown) {
    console.warn('Could not read chat recovery choices', error)
    return { canSwitchAccount: false }
  }
}
