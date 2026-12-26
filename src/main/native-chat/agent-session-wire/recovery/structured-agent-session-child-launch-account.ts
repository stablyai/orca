import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'

/** Whether a child launched under the account a start would use now. A child still starting or
 *  closing, or an account that cannot be read, is `unknown`. In one home, the account key a start
 *  would record now tells accounts apart (agy swaps its one login there). */
export async function childLaunchAccount(
  child: StructuredAgentSessionHostSession['child'],
  current: (() => Promise<AgentSessionAccountHome | null>) | undefined,
  currentKey: (() => string | null) | undefined,
  authRetired?: () => boolean,
  keepChild?: boolean
): Promise<'same' | 'other' | 'unknown'> {
  if (!child || child.phase === 'starting' || child.close) {
    return 'unknown'
  }
  if (authRetired?.() === true) {
    return 'other'
  }
  if (keepChild) {
    return 'unknown'
  }
  const home = child.accountHome && current ? await current().catch(() => null) : undefined
  if (home && !agentSessionAccountHomesEqual(home, child.accountHome!)) {
    return 'other'
  }
  const key = child.accountKey === undefined ? null : (currentKey?.() ?? null)
  if (key !== null && key !== child.accountKey) {
    return 'other'
  }
  return home || (home === undefined && key !== null) ? 'same' : 'unknown'
}

/** After the chat's own account pick, a live agent that cannot prove its account counts as being on
 *  another: only proof lets the next prompt reach it. */
export async function launchedOffPickedAccount(
  ...reads: Parameters<typeof childLaunchAccount>
): Promise<boolean> {
  const [child] = reads
  const account = await childLaunchAccount(...reads)
  return (
    account === 'other' ||
    (account === 'unknown' && !!child && child.phase !== 'starting' && !child.close)
  )
}

/** Loop-free while a start launches under the account `current` reads; unreadable account evidence
 *  replaces nothing. */
export async function launchedUnderOtherAccount(
  ...reads: Parameters<typeof childLaunchAccount>
): Promise<boolean> {
  return (await childLaunchAccount(...reads)) === 'other'
}
