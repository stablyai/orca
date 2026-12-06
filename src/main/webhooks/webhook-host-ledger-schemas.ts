import { z } from 'zod'
import {
  WEBHOOK_CALL_ID_PATTERN,
  WEBHOOK_CALL_STATES,
  WEBHOOK_HOOK_ID_PATTERN
} from '../../shared/connector-webhook-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const HookId = lazyZodSchema(() => z.string().regex(WEBHOOK_HOOK_ID_PATTERN))
const Epoch = lazyZodSchema(() => z.number().int().nonnegative())

// received: taken and acknowledged, not yet offered to the automation.
const LedgerCallState = lazyZodSchema(() => z.enum(['received', ...WEBHOOK_CALL_STATES]))
export type LedgerCallState = z.infer<typeof LedgerCallState>

const LedgerCall = lazyZodSchema(() =>
  z.object({
    callId: z.string().regex(WEBHOOK_CALL_ID_PATTERN),
    hookId: HookId,
    automationId: z.string().min(1),
    triggerId: z.string().min(1),
    occurredAt: z.number(),
    subject: z.string().optional(),
    epoch: Epoch,
    sample: z.literal(true).optional(),
    /** The hook's first call that wasn't a sample. */
    first: z.literal(true).optional(),
    /** A host-level hook's call, bound to the automation and rule it was routed to. */
    routed: z.literal(true).optional(),
    /** The id its run will have, bound before the cloud is asked to start it, so every ask names one run. */
    reservedRunId: z.string().optional(),
    /** The call's file, written once its run was cleared to start; it goes with the row. */
    file: z.string().optional(),
    state: LedgerCallState,
    runId: z.string().optional(),
    reason: z.string().optional(),
    /** waiting_capacity: when the run caps have room again. */
    retryAt: z.number().optional(),
    updatedAt: z.number()
  })
)
export type LedgerCall = z.infer<typeof LedgerCall>

export const LedgerHook = lazyZodSchema(() =>
  z.object({
    hookId: HookId,
    automationId: z.string().min(1),
    botId: z.string().min(1),
    /** The newest generation this host has seen; a delivery below it is refused. */
    epoch: Epoch,
    /** What the cloud last confirmed. */
    state: z.enum(['pending', 'live', 'paused']),
    /** A call that wasn't a sample has arrived. */
    called: z.literal(true).optional(),
    /** A pause, resume or delete the cloud hasn't confirmed; retried with its operationId until it does. */
    change: z
      .object({ state: z.enum(['live', 'paused', 'deleted']), operationId: z.string().min(1) })
      .optional()
  })
)
export type LedgerHook = z.infer<typeof LedgerHook>

// A create that may have minted a hook before its automation was saved.
const LedgerIntent = lazyZodSchema(() =>
  z.object({
    operationId: z.string().min(1),
    automationId: z.string().min(1),
    botId: z.string().min(1),
    hookId: HookId.optional(),
    createdAt: z.number()
  })
)
export type LedgerIntent = z.infer<typeof LedgerIntent>

const AccountLedger = lazyZodSchema(() =>
  z.object({
    email: z.string().min(1).optional(),
    hooks: z.array(LedgerHook),
    calls: z.array(LedgerCall),
    intents: z.array(LedgerIntent)
  })
)
export type AccountLedger = z.infer<typeof AccountLedger>

export const StoredLedger = lazyZodSchema(() =>
  z.object({
    account: z.string().min(1),
    email: z.string().min(1).optional(),
    hooks: z.array(LedgerHook),
    calls: z.array(LedgerCall),
    intents: z.array(LedgerIntent),
    otherAccounts: z.record(z.string().min(1), AccountLedger).optional()
  })
)
export type StoredLedger = z.infer<typeof StoredLedger>

/** Merges per-account newer-agent hooks from disk into a loaded ledger without overwriting ledger copies. */
export function mergeStoredNewerAgentHooks(
  stored: StoredLedger | null,
  byAccount: Record<string, LedgerHook[]>
): StoredLedger | null {
  const accounts = Object.keys(byAccount)
  if (accounts.length === 0) {
    return stored
  }
  const mergeHooks = (existing: LedgerHook[], extra: LedgerHook[] | undefined): LedgerHook[] => {
    if (!extra || extra.length === 0) {
      return existing
    }
    const listed = new Set(existing.map((hook) => hook.hookId))
    return [...existing, ...extra.filter((hook) => !listed.has(hook.hookId))]
  }
  if (!stored) {
    const [first, ...rest] = accounts
    const otherAccounts = Object.fromEntries(
      rest.map((acct) => [acct, { hooks: byAccount[acct] ?? [], calls: [], intents: [] }])
    )
    return {
      account: first,
      hooks: byAccount[first] ?? [],
      calls: [],
      intents: [],
      ...(rest.length > 0 ? { otherAccounts } : {})
    }
  }
  const otherAccounts: Record<string, AccountLedger> = { ...stored.otherAccounts }
  for (const [acct, hooks] of Object.entries(byAccount)) {
    if (acct === stored.account) {
      continue
    }
    const prior = otherAccounts[acct]
    otherAccounts[acct] = prior
      ? { ...prior, hooks: mergeHooks(prior.hooks, hooks) }
      : { hooks, calls: [], intents: [] }
  }
  return {
    ...stored,
    hooks: mergeHooks(stored.hooks, byAccount[stored.account]),
    ...(Object.keys(otherAccounts).length > 0 ? { otherAccounts } : {})
  }
}

/** Preserves the outgoing account's hooks/calls/intents in `otherAccounts` when switching to `account`. */
export function switchStoredLedgerAccount(
  previous: StoredLedger | null,
  account: string,
  accountEmail: string | undefined
): StoredLedger {
  const otherAccounts: Record<string, AccountLedger> = { ...previous?.otherAccounts }
  if (
    previous &&
    previous.account !== account &&
    (previous.hooks.length > 0 || previous.calls.length > 0 || previous.intents.length > 0)
  ) {
    otherAccounts[previous.account] = {
      ...(previous.email ? { email: previous.email } : {}),
      hooks: previous.hooks,
      calls: previous.calls,
      intents: previous.intents
    }
  }
  const restored = previous?.account === account ? previous : otherAccounts[account]
  delete otherAccounts[account]
  const email = accountEmail ?? restored?.email
  return {
    account,
    hooks: restored?.hooks ?? [],
    calls: restored?.calls ?? [],
    intents: restored?.intents ?? [],
    ...(email ? { email } : {}),
    ...(Object.keys(otherAccounts).length > 0 ? { otherAccounts } : {})
  }
}
