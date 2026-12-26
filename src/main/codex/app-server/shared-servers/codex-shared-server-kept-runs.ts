import { agentSessionAccountHomePath } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { KeptProviderRelayUnreachableError } from '../../../provider-relay/app-provider-relays'
import { providerRelayPlacedRunOf } from '../../../provider-relay/provider-relay-placed-records'
import type { PooledRelayRun } from '../../../provider-relay/provider-relay-pooled-runs'
import type { CodexLaunchAccountBinding } from '../codex-app-server-connection-types'
import type { CodexSharedServerSpec } from './codex-shared-server-key'

export {
  pooledRelayRunFromRecord as codexPooledRunFromRecord,
  pooledRelayRunGate as codexPooledRunGate,
  pooledRelayRunOf as codexPooledRunOf,
  type PooledRelayRun as CodexPooledRun,
  type PooledRelayServerPlacement as CodexPooledServerPlacement
} from '../../../provider-relay/provider-relay-pooled-runs'

/** The launch key a shared server's relay was named with (`codex-pool:<key>:<id>`). */
export function codexSharedRelayServerKey(chatKey: string): string | null {
  return /^codex-pool:([a-f0-9]{64}(?::app)?):[^:]+$/.exec(chatKey)?.[1] ?? null
}

export function sameCodexRun(left: PooledRelayRun | null, right: PooledRelayRun | null): boolean {
  return (
    left?.relayId === right?.relayId &&
    left?.workload === right?.workload &&
    left?.daemon.instance === right?.daemon.instance
  )
}

export class CodexKeptWorkActiveError extends KeptProviderRelayUnreachableError {
  constructor(
    sessionId: string,
    readonly run: PooledRelayRun
  ) {
    super(sessionId, 'held-by-other')
  }
}

export type CodexAccountTarget = Pick<CodexSharedServerSpec, 'launchAccount'> & {
  launch: Pick<CodexSharedServerSpec['launch'], 'env' | 'envToDelete'>
}

const sameHome = (a: string, b: string) =>
  a === b || normalizeRuntimePathForComparison(a) === normalizeRuntimePathForComparison(b)

function account({ launch, launchAccount }: CodexAccountTarget): CodexLaunchAccountBinding | null {
  const home = launch.env?.CODEX_HOME
  if (
    (home === undefined && launchAccount?.route === 'managed') ||
    launch.envToDelete?.includes('CODEX_HOME') ||
    (launchAccount?.codexHome && home !== undefined && !sameHome(launchAccount.codexHome, home))
  ) {
    return null
  }
  return { route: 'unknown', ...launchAccount, codexHome: home ?? launchAccount?.codexHome ?? null }
}

export function codexAccountMatches(
  request: CodexAccountTarget,
  physical: CodexAccountTarget | null,
  kept?: CodexLaunchAccountBinding
): boolean {
  const target = account(request)
  const actual = physical ? account(physical) : kept
  if (!target || (physical && !actual)) {
    return false
  }
  if (
    physical &&
    actual &&
    kept &&
    ((actual.codexHome && kept.codexHome && !sameHome(actual.codexHome, kept.codexHome)) ||
      (actual.route !== 'unknown' && kept.route !== 'unknown' && actual.route !== kept.route) ||
      (actual.accountId && kept.accountId && actual.accountId !== kept.accountId))
  ) {
    return false
  }
  return matches(target, actual)
}

function matches(
  target: CodexLaunchAccountBinding,
  actual?: CodexLaunchAccountBinding | null
): boolean {
  if (target.codexHome && (!actual?.codexHome || !sameHome(target.codexHome, actual.codexHome))) {
    return false
  }
  return (
    (!target.accountId || target.accountId === actual?.accountId) &&
    (target.route === 'unknown' ||
      (target.route === actual?.route && (target.route !== 'managed' || !!actual?.accountId)))
  )
}

export function placedCodexAccount(
  sessionId: string,
  run: PooledRelayRun
): CodexLaunchAccountBinding | undefined {
  const snapshot = providerRelayPlacedRunOf(sessionId)
  const prior = snapshot?.record.launchedAccount
  if (
    !snapshot ||
    !prior ||
    !sameCodexRun(run, { ...snapshot.placement, workload: snapshot.placement.workload ?? '' })
  ) {
    return
  }
  const { fence, launchFence } = snapshot.placement
  if (prior.fence < (launchFence ?? fence) || prior.fence > fence) {
    return
  }
  return {
    route: prior.route ?? 'unknown',
    codexHome: agentSessionAccountHomePath(prior.accountHome),
    ...(prior.accountId ? { accountId: prior.accountId } : {})
  }
}
