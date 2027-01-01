import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import type { Reason } from './manual-switch-progress'
import { isDeepStrictEqual } from 'node:util'
import { savedCodexUser } from '../../../codex-accounts/credentials/saved-codex-user'
import { codexUsesHostCredentials } from '../../../codex/structured/launch/codex-configured-launch-defaults'
import { isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import * as auth from '../../../codex/structured/launch/codex-auth-epoch'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService as Runtime } from '../../orca-runtime'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { manualAccountMovesEnabled } from '../launch/structured-agent-account-route'

export type Provider = 'claude' | 'codex'
export type Pick = ReturnType<typeof capturePick>
export function capturePick(runtime: Runtime, provider: Provider, accountId: string | null) {
  const store = runtime.parts.host.requireStore()
  const settings = store.getSettings()
  const host = getStructuredAgentSessionHost()
  const adapter = runtime.parts.usageLimits.getAutomaticSwitchRuntime().adapters.get(provider)
  const terminal = adapter?.terminal
  const revision = terminal?.accountRevision?.()
  const route = terminal ? terminal.hostAccount() : accountId
  const accounts = (s: typeof settings) =>
    provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
  let roster = accounts(settings)
  const target = roster?.find((row) => row.id === accountId)
  const identity = (row: typeof target) =>
    row && {
      ...row,
      updatedAt: undefined,
      chatgptUser: undefined,
      workspaceLabel: undefined,
      organizationName: undefined
    }
  let user = target && 'managedHomePath' in target && savedCodexUser(target)?.id
  const home =
    provider === 'codex' &&
    (target && 'managedHomePath' in target ? target.managedHomePath : getSystemCodexHomePath())
  const epoch = home ? auth.codexReplayAuthEpochForHome(home) : 0
  const available = new Set(
    (roster ?? []).filter((a) => a.signedOutAt === undefined && !a.wslDistro).map((a) => a.id)
  )
  const hasAccount = (id: string | null) => id === null || available.has(id)
  const label =
    accountId === null
      ? 'System default'
      : (getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, accountId) ??
        target?.email)
  const controller = new AbortController()
  const signal = host ? AbortSignal.any([controller.signal, host.moveSignal()]) : controller.signal
  const current = () => {
    const s = store.getSettings()
    if (roster !== accounts(s)) {
      const row = accounts(s)?.find((a) => a.id === accountId)
      const next = row && 'managedHomePath' in row && savedCodexUser(row)?.id
      if (!isDeepStrictEqual(identity(row), identity(target)) || (user && user !== next)) {
        return false
      }
      user = next
      roster = accounts(s)
    }
    return (
      !!label &&
      hasAccount(accountId) &&
      (!accountId || !s.pausedAccounts?.[provider]?.includes(accountId)) &&
      !isHostStoppingOrShuttingDown() &&
      (!home || auth.codexAuthIdentityCurrent(home, epoch)) &&
      s.agentDefaultEnv === settings.agentDefaultEnv &&
      !signal.aborted &&
      manualAccountMovesEnabled(provider) &&
      host === getStructuredAgentSessionHost() &&
      hostSelectionId(provider, s) === accountId &&
      s.codexShareHistoryAcrossAccounts === settings.codexShareHistoryAcrossAccounts &&
      terminal?.accountRevision?.() === revision &&
      (!terminal || terminal.hostAccount() === route)
    )
  }
  return {
    runtime,
    provider,
    accountId,
    route,
    get auto() {
      return isAutomaticSwitchingOn(store.getSettings(), provider)
    },
    running: () => !isHostStoppingOrShuttingDown() && !host?.moveSignal().aborted,
    host,
    adapter,
    credentials: async () => {
      if (!home) {
        return true
      }
      const { namedAccount } =
        await import('../../../codex-accounts/runtime-home/routing/named-codex-launch-home')
      const { codexManagedAccounts = [] } = store.getSettings()
      namedAccount({ codexManagedAccounts }, accountId)
      return codexUsesHostCredentials(home, settings.agentDefaultEnv?.codex ?? {})
    },
    accountLabel: label ?? '',
    manualSwitchId: randomUUID(),
    controller,
    signal,
    current
  }
}

type Row = {
  key: string
  live: boolean
  /** Its turn is held by a question, so moving interrupts no work. */
  waitsForPerson?: boolean
  limitTurn?: string
  /** The turn this move would interrupt. */
  turn?: string
  run?: () => Promise<Reason | undefined>
  wait?: () => Promise<void>
}
type Inspect = (starting?: boolean) => Promise<Row | undefined>
export type Batch = {
  pressed?: string
  unavailable?: number
  rows: Map<string, Inspect>
  /** The turns the question said it would interrupt, by session. */
  asked?: ReadonlyMap<string, string>
  /** Whether the question said that work would be interrupted. */
  warned?: boolean
  running?: (keys: Map<string, string>) => boolean
  /** Whether a session that did not move is still open on another account. */
  stayed?: (id: string) => boolean
  prepare?: (id: string) => Promise<unknown> | undefined
  counts?: (keys: Map<string, string>) => Record<string, number>
  release?: () => void
}
