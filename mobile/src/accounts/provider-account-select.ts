import { accountPlace } from './account-place'
import type { AccountsSnapshot } from './accounts-snapshot'
import type { ProviderKey } from './usage/usage-selectors'
import { isWriteUnconfirmed } from '../transport/rpc/remembered-write'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { waitForRpcClientReconnected } from '../transport/rpc/rpc-client-reconnect-wait'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'

const RECONNECT_WAIT_MS = 60_000
const latestPicks = new WeakMap<RpcClient, Map<string, object>>()

/** Picking an account twice is picking it once, so a pick whose answer was lost goes out again once the
 *  computer is back, instead of reading as refused. */
export async function sendAccountPick<T>(
  client: RpcClient,
  place: string,
  send: () => Promise<T>
): Promise<T> {
  const pick = {}
  const picks = latestPicks.get(client) ?? new Map<string, object>()
  latestPicks.set(client, picks.set(place, pick))
  try {
    return await send()
  } catch (lost) {
    if (
      isWriteUnconfirmed(lost) &&
      (await waitForRpcClientReconnected(client, RECONNECT_WAIT_MS)) &&
      // A newer pick stands.
      picks.get(place) === pick
    ) {
      return send()
    }
    throw lost
  }
}

/** Selects a saved Claude or Codex account (null: System default) on the host, for every chat of
 *  that agent there. Throws the host's message when it refuses. */
export async function requestProviderAccountSelect(
  client: RpcClient,
  snapshot: AccountsSnapshot | null,
  provider: ProviderKey,
  accountId: string | null,
  limitedChat?: { sessionId: string; turnItemId: string }
): Promise<void> {
  // The tapped account's own place, not the one shown: the host refuses an account of another place.
  const account = provider === 'codex' && snapshot?.codex.accounts.find((a) => a.id === accountId)
  const codexTarget =
    provider !== 'codex' ? null : account ? accountPlace(account) : snapshot?.rateLimits.codexTarget
  if (provider === 'codex' && !codexTarget) {
    return
  }
  const method =
    provider === 'claude'
      ? 'accounts.selectClaude'
      : codexTarget?.runtime === 'wsl'
        ? 'accounts.selectCodexForTarget'
        : 'accounts.selectCodex'
  // Use distinct WSL-targeted RPC: older hosts silently strip unknown fields, so version skew must fail before mutation.
  const params =
    codexTarget?.runtime === 'wsl'
      ? { accountId, target: codexTarget }
      : { accountId, ...(limitedChat && { limitedChat }) }
  // Windows and each WSL distro keep an account of their own.
  const place = [provider, codexTarget?.wslDistro].join()
  const res = await sendAccountPick(client, place, () => client.sendRequest(method, params))
  if (!res.ok) {
    throw new RpcRefusedError(res.error.code, res.error.message, res.error.data)
  }
}
