import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import {
  dismissAutomaticAccountSwitchCuts,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { startSpan } from '../../observability/tracer'

type FloorSettings = Pick<
  AutomaticAccountSwitchSettings,
  'automaticAccountSwitchFloors' | 'accountCooldowns' | 'accountFallbackCooldowns'
>
type HostSelectionSettings = Partial<
  Pick<
    GlobalSettings,
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
  >
>

export function markManagedAccountSignedOut<
  T extends { id: string; lastAuthenticatedAt: number; signedOutAt?: number }
>(accounts: readonly T[], accountId: string, signedOutAt: number): T[] | null {
  const match = accounts.find((account) => account.id === accountId)
  if (
    !match ||
    match.lastAuthenticatedAt > signedOutAt ||
    (match.signedOutAt ?? 0) >= signedOutAt
  ) {
    return null
  }
  return accounts.map((account) =>
    account.id === accountId ? { ...account, signedOutAt } : account
  )
}

export function automaticHostPick(
  provider: OrderedAccountProvider,
  settings: HostSelectionSettings
) {
  const selection =
    provider === 'claude'
      ? settings.activeClaudeManagedAccountIdsByRuntime
      : settings.activeCodexManagedAccountIdsByRuntime
  const pick = selection?.hostPick
  return pick?.by === 'automatic' && pick.id === selection?.host ? pick.id : undefined
}

export function hostSelectionId(
  provider: OrderedAccountProvider,
  settings: HostSelectionSettings
): string | null {
  return provider === 'claude'
    ? (settings.activeClaudeManagedAccountIdsByRuntime?.host ??
        settings.activeClaudeManagedAccountId ??
        null)
    : (settings.activeCodexManagedAccountIdsByRuntime?.host ??
        settings.activeCodexManagedAccountId ??
        null)
}

/** Settles once usage-limited agents were offered the picked account; undefined when none are. */
type Picked = (
  provider: OrderedAccountProvider | 'antigravity',
  accountId: string | null
) => Promise<unknown> | undefined
export const manualHostSelections = new WeakMap<object, Picked>()

type SelectionListener = (
  queue: HostAccountMutationQueue,
  picked: string | null,
  repeat: boolean,
  result?: unknown
) => void
export const selectionCommits = new WeakMap<object, SelectionListener>()
export type LimitedChat = { sessionId: string; turnItemId: string }
export const selectionReceipts = new WeakMap<
  object,
  (owner: string, id: string | null, limitedChat?: LimitedChat) => string | undefined
>()

type SelectionReply = {
  accounts?: { id: string; needsSignIn?: true; mismatchedLogin?: object }[]
  systemDefault?: { authKind: string }
  systemDefaultNeedsSignIn?: string
}

export async function desktopSelection<T extends SelectionReply>(
  operation: Promise<T>,
  accountId: string | null,
  owner?: string,
  limitedChat?: LimitedChat
): Promise<T & { manualSwitchId?: string }> {
  const result = await operation
  const bind = owner && selectionReceipts.get(result)
  if (!owner || !bind) {
    return result
  }
  const row = result.accounts?.find((a) => a.id === accountId)
  if (
    accountId
      ? row?.needsSignIn || row?.mismatchedLogin
      : result.systemDefaultNeedsSignIn ||
        (result.systemDefault && result.systemDefault.authKind !== 'oauth')
  ) {
    return result
  }
  const manualSwitchId = bind(owner, accountId, limitedChat)
  return manualSwitchId && owner !== 'mobile' ? { ...result, manualSwitchId } : result
}

export class AccountMovesPending extends Error {
  constructor(readonly drained: Promise<boolean>) {
    super('Account moves in progress')
    this.name = 'AccountMovesPending'
  }
}

const KEY = 'accounts'

/** Serializes one provider's account changes and keeps a person's apart from the automatic switch's. */
export class HostAccountMutationQueue {
  private readonly queue = new Map<string, Promise<void>>()

  constructor(
    readonly provider: OrderedAccountProvider,
    private readonly store: {
      getSettings: () => HostSelectionSettings & FloorSettings
      updateSettings: (patch: FloorSettings) => unknown
    },
    /** Whether a saved account runs on the System default login, which then holds its mark. */
    private readonly coveredBySystemDefault: (accountId: string) => boolean = () => false
  ) {}

  readonly idle = (): boolean => !this.queue.has(KEY)

  private activeBatches = 0
  private drain?: PromiseWithResolvers<boolean>

  get movesFinished() {
    return this.drain?.promise
  }

  async runMoves(run: () => Promise<void>, running = () => true) {
    this.activeBatches++
    const drain = (this.drain ??= Promise.withResolvers<boolean>())
    try {
      await run()
    } finally {
      if (--this.activeBatches === 0) {
        this.drain = undefined
        drain.resolve(running())
      }
    }
  }

  async waitForIdle(deadline: number) {
    for (let tail = this.queue.get(KEY); tail; tail = this.queue.get(KEY)) {
      if (!(await awaitWithinDeadline(tail, deadline, Date.now)).ok) {
        return false
      }
    }
    return true
  }

  /** A person's change (pick, add, sign in again, remove). When it leaves the host on another
   *  account, quota stops up to then no longer switch it: only a later stop may override it. */
  person<T>(change: () => Promise<T>, kind?: 'select'): Promise<T> {
    return runKeyedSerializedOperation(this.queue, KEY, async () => {
      const before = hostSelectionId(this.provider, this.store.getSettings())
      let result: T | undefined
      let selected = false
      try {
        result = await change()
        selected = kind === 'select'
        return result
      } finally {
        const settings = this.store.getSettings()
        const picked = hostSelectionId(this.provider, settings)
        if (picked !== before) {
          this.trace(before, picked, 'person')
          this.store.updateSettings({
            ...dismissAutomaticAccountSwitchCuts(settings, [this.provider]),
            ...this.pickedAccountMarkCleared(settings, picked)
          })
          if (selected) {
            void manualHostSelections.get(this.store)?.(this.provider, picked)
          }
        }
        if (picked !== before || selected) {
          const reply = selected ? result : undefined
          selectionCommits.get(this.store)?.(this, picked, picked === before, reply)
        }
      }
    })
  }

  /** A person picked this account: the mark a quota stop left on it no longer holds it out. */
  private pickedAccountMarkCleared(
    settings: FloorSettings,
    picked: string | null
  ): Pick<FloorSettings, 'accountCooldowns' | 'accountFallbackCooldowns'> | null {
    try {
      const covered = picked !== null && this.coveredBySystemDefault(picked)
      const payers = [
        codec.hostCooldownPayer(this.provider, picked, covered),
        covered && picked ? { kind: 'managed' as const, id: picked } : undefined
      ]
      const drop = (m: FloorSettings['accountCooldowns']) => {
        const rest = codec.prunePayerCooldowns(this.provider, m?.[this.provider], payers)
        return rest ? { ...m, [this.provider]: rest } : undefined
      }
      const [cd, fb] = [drop(settings.accountCooldowns), drop(settings.accountFallbackCooldowns)]
      if (!cd && !fb) {
        return null
      }
      return { ...(cd && { accountCooldowns: cd }), ...(fb && { accountFallbackCooldowns: fb }) }
    } catch (error) {
      // The pick already committed; a failed login read must not replace its result.
      console.warn('[accounts] Could not clear the picked account limit mark:', error)
      return null
    }
  }

  /** The automatic switch's select: skipped while a change is queued, and it leaves earlier stops
   *  in place so one already open on the destination still chains on. */
  automaticSwitchIfIdle<T>(
    select: (stillIdle: () => boolean) => Promise<T>
  ): Promise<T | undefined> {
    if (this.drain) {
      return Promise.reject(new AccountMovesPending(this.drain.promise))
    }
    if (!this.idle()) {
      return Promise.resolve(undefined)
    }
    const selected = runKeyedSerializedOperation(this.queue, KEY, async () => {
      const before = hostSelectionId(this.provider, this.store.getSettings())
      let blocked: Promise<boolean> | undefined
      try {
        return await select(() => {
          blocked = this.movesFinished
          return !blocked && this.queue.get(KEY) === tail
        })
      } catch (error) {
        throw blocked ? new AccountMovesPending(blocked) : error
      } finally {
        const after = hostSelectionId(this.provider, this.store.getSettings())
        if (after !== before) {
          this.trace(before, after, 'automatic')
          selectionCommits.get(this.store)?.(this, after, false)
        }
      }
    })
    const tail = this.queue.get(KEY)
    return selected
  }

  /** Persists each host account change so a later unexpected switch can be traced to its cause. */
  private trace(from: string | null, to: string | null, cause: 'person' | 'automatic'): void {
    startSpan('accounts.select', { attributes: { provider: this.provider, from, to, cause } }).end()
  }
}
