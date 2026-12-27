import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import * as order from '../../../shared/agent-accounts/next-account-in-order'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import { normalizeProviderAccountOrder } from '../../../shared/agent-accounts/provider-account-order'
import { switchDestinationBlock } from '../../../shared/agent-accounts/switch-destination'
import {
  cutCooldownResetAt,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import {
  isOnwardSwitchCutEligible,
  readHandledSwitchRoot
} from '../../providers/accounts/automatic-switch-onward'
import { readAgyConversationBackend } from '../sessions/agy-conversation-backend'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityNativeCredential } from '../credentials/native-credential-codec'
import { antigravityOAuthGrant } from './native-account-usage-schema'
import { pickAutomaticSwitchSkipReason } from '../../providers/accounts/automatic-switch-reason'

export type AgyQuotaGroup = 'gemini' | '3p' | 'all'

/** Maps an Antigravity model id to its shared quota group; unknown models cool all groups. */
export const agyQuotaGroup = (model?: string): AgyQuotaGroup => {
  const id = model?.trim()
  return !id
    ? 'all'
    : /^(?:google\/)?(?:gemini|gemma)-|^tab_/i.test(id)
      ? 'gemini'
      : /^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i.test(id)
        ? '3p'
        : 'all'
}

export function agyRecordResumeCursor(
  record: Pick<AgentSessionRecord, 'provider' | 'providerHandleChain'> | null | undefined
): string | null | undefined {
  if (record?.provider !== 'antigravity' || !record.providerHandleChain?.length) {
    return null
  }
  const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  return handle?.agent === 'antigravity' && handle.transport === 'acp'
    ? handle.resumeCursor
    : undefined
}

export function agyRecordQuotaGroup(
  record: Pick<AgentSessionRecord, 'provider' | 'providerHandleChain'> | null | undefined,
  cache?: Map<string, { cursor: string | undefined; group: string }>,
  sessionId?: string
): string {
  const cursor = agyRecordResumeCursor(record)
  if (cursor === null) {
    return ''
  }
  const cached = sessionId ? cache?.get(sessionId) : undefined
  if (cached && cached.cursor === cursor) {
    return cached.group
  }
  const group = agyQuotaGroup(readAgyConversationBackend(cursor)?.model)
  if (sessionId) {
    cache?.set(sessionId, { cursor, group })
  }
  return group
}

export const agyCooldownKey = (accountId: string, group: AgyQuotaGroup): string =>
  codec.encodeAccountCooldownKey('antigravity', { kind: 'managed', id: accountId }, `a.${group}`) ??
  `${accountId}:${group}`

function matchesAgyBucketGroup(
  bucket: NonNullable<ProviderRateLimits['buckets']>[number],
  group: AgyQuotaGroup
): boolean {
  return (
    group === 'all' ||
    (bucket.id
      ? bucket.id.startsWith(`${group}-`)
      : group === 'gemini'
        ? /^gemini\b/i.test(bucket.group ?? '')
        : Boolean(bucket.group && !/^gemini\b/i.test(bucket.group)))
  )
}

export function agyGroupSpentUntil(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number
): number | null | undefined {
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.extraUsage?.enabled ||
    now - reading.updatedAt > staleMs ||
    !reading.buckets?.length
  ) {
    return undefined
  }
  let until: number | undefined
  for (const bucket of reading.buckets) {
    if (matchesAgyBucketGroup(bucket, group) && bucket.usedPercent >= 100) {
      if (bucket.resetsAt === null) {
        return null
      }
      if (bucket.resetsAt > now) {
        until = Math.max(until ?? 0, bucket.resetsAt)
      }
    }
  }
  return until
}

export function agyCooldownUntil(
  cooldowns: Readonly<Record<string, number>> | undefined,
  account: string,
  group: AgyQuotaGroup,
  now: number
) {
  const p = [codec.hostCooldownPayer('antigravity', account)]
  const d = order.deriveAccountQuotaDemand({ provider: 'antigravity', group })
  return order.payerCooldownUntil('antigravity', p, d, cooldowns, now)
}

export const isAgyAccountCoolingDown = (
  cooldowns: Readonly<Record<string, number>> | undefined,
  accountId: string,
  group: AgyQuotaGroup,
  now: number
): boolean => agyCooldownUntil(cooldowns, accountId, group, now) !== undefined

type AgyMarks = Pick<
  AutomaticAccountSwitchSettings,
  'accountCooldowns' | 'accountCooldownRefusedAt'
>

// Usage can lag a refusal, so a reading taken sooner after it proves nothing.
const REFUSAL_MARGIN_MS = 10 * 60_000
const ROOM_BELOW_PERCENT = 90
const GEMINI_BUCKETS = ['gemini-5h', 'gemini-weekly']
const THIRD_PARTY_BUCKETS = ['3p-5h', '3p-weekly']
const GROUP_BUCKETS: readonly (readonly [AgyQuotaGroup, readonly string[]])[] = [
  ['gemini', GEMINI_BUCKETS],
  ['3p', THIRD_PARTY_BUCKETS],
  ['all', [...GEMINI_BUCKETS, ...THIRD_PARTY_BUCKETS]]
]

/** The saved marks without those of `accountId` that a reading after its last refusal disproves. */
export function standingAgyCooldowns(
  marks: AgyMarks,
  accountId: string,
  reading: ProviderRateLimits | null | undefined,
  now: number,
  staleMs: number
): Readonly<Record<string, number>> | undefined {
  const cooldowns = marks.accountCooldowns?.antigravity
  const refusedAt = marks.accountCooldownRefusedAt?.antigravity
  if (
    !cooldowns ||
    !refusedAt ||
    reading?.status !== 'ok' ||
    reading.error !== null ||
    reading.updatedAt > now ||
    now - reading.updatedAt > staleMs
  ) {
    return cooldowns
  }
  const hasRoom = (id: string) =>
    (reading.buckets?.find((bucket) => bucket.id === id)?.usedPercent ?? 100) < ROOM_BELOW_PERCENT
  const allMatchingHaveRoom = (group: AgyQuotaGroup) =>
    (reading.buckets ?? []).every(
      (bucket) =>
        !matchesAgyBucketGroup(bucket, group) ||
        (Number.isFinite(bucket.usedPercent) && bucket.usedPercent < ROOM_BELOW_PERCENT)
    )
  const recovered = new Set(
    GROUP_BUCKETS.flatMap(([group, buckets]) => {
      const key = agyCooldownKey(accountId, group)
      return key in cooldowns &&
        reading.updatedAt >= (refusedAt[key] ?? Infinity) + REFUSAL_MARGIN_MS &&
        buckets.every(hasRoom) &&
        allMatchingHaveRoom(group)
        ? [key]
        : []
    })
  )
  return recovered.size
    ? Object.fromEntries(Object.entries(cooldowns).filter(([key]) => !recovered.has(key)))
    : cooldowns
}

/** Saves refusals newer than the noted ones, even when their mark keeps its reset date. */
export function agyRefusalPatch(
  marks: AgyMarks,
  refusals: Readonly<Record<string, number>>
): Pick<AgyMarks, 'accountCooldownRefusedAt'> {
  const noted = marks.accountCooldownRefusedAt?.antigravity
  const newer = Object.entries(refusals).filter(([key, at]) => at > (noted?.[key] ?? 0))
  return newer.length
    ? {
        accountCooldownRefusedAt: {
          ...marks.accountCooldownRefusedAt,
          antigravity: { ...noted, ...Object.fromEntries(newer) }
        }
      }
    : {}
}

export const isAgyCredentialSignedIn = (
  parsed: Pick<AntigravityNativeCredential, 'refreshToken' | 'accessTokenExpiresAt'>,
  now: number
): boolean =>
  Boolean(parsed.refreshToken) ||
  parsed.accessTokenExpiresAt === null ||
  parsed.accessTokenExpiresAt > now

export function readAgySwitchBackups(
  vault: AntigravityAccountVault,
  parse: (credentials: StoredAntigravityAccount['credentials']) => AntigravityNativeCredential,
  paused: ReadonlySet<string>,
  now: number
) {
  const source = !vault.pendingAutomaticSelection
    ? vault.accounts.find((account) => account.id === vault.selectedAccountId)
    : undefined
  if (!source || !vault.selectedAccountId) {
    return undefined
  }
  let sourceGrant: string | undefined
  try {
    sourceGrant = antigravityOAuthGrant(parse(source.credentials))
  } catch {
    return undefined
  }
  const backups: { account: StoredAntigravityAccount; parsed: AntigravityNativeCredential }[] = []
  const flags = { paused: false, notSignedIn: false }
  const ordered = normalizeProviderAccountOrder(vault.accounts, vault.accountOrder)
  for (const account of order.accountsAfterInOrder(ordered, vault.selectedAccountId)) {
    if (source.subject && source.subject === account.subject) {
      continue
    }
    if (switchDestinationBlock(account, paused) === 'paused') {
      flags.paused = true
      continue
    }
    try {
      const parsed = parse(account.credentials)
      const grant = antigravityOAuthGrant(parsed)
      if (sourceGrant && grant && sourceGrant === grant) {
        continue
      }
      if (account.updatedAt > (account.signedOutAt ?? -1) && isAgyCredentialSignedIn(parsed, now)) {
        backups.push({ account, parsed })
      } else {
        flags.notSignedIn = true
      }
    } catch {
      flags.notSignedIn = true
    }
  }
  return {
    selectedAccountId: vault.selectedAccountId,
    selected: source,
    accountCount: vault.accounts.length,
    accountIds: new Set(vault.accounts.map((account) => account.id)),
    backups,
    noBackupReason: pickAutomaticSwitchSkipReason(flags)
  }
}

type AgySwitchCutLike = {
  id: string
  record?: Pick<AgentSessionRecord, 'launchedAccount' | 'providerHandleChain' | 'accountHome'>
  subject?: { kind: 'terminal'; model?: string }
  cut: {
    chain: number
    turnEndedAt: number
    fence?: number
    resetsAt?: number
    turnItemId: string
    switchOnly?: true
  }
  home: AgentSessionRecord['accountHome']
  onward?: { accountId: string; signedOutAt: number }
}

export function parseEligibleAgySwitchCut<T extends AgySwitchCutLike>(
  trigger: T,
  after: number,
  now: number,
  handled: ReadonlySet<string>,
  deps: {
    cutId: string
    isCurrent: (cut: T) => boolean
    source: string | undefined
    sameHome: boolean
  }
) {
  const { cut, record, subject, onward } = trigger
  const handledOk = onward
    ? isOnwardSwitchCutEligible(handled, deps.cutId, onward.accountId, undefined, {
        maxHops: Infinity
      })
    : !readHandledSwitchRoot(handled, deps.cutId).present
  if (
    cut.chain !== 0 ||
    cut.turnEndedAt <= after ||
    cut.turnEndedAt > now ||
    (!onward && !cut.switchOnly && cutCooldownResetAt(cut, now) <= now) ||
    !handledOk ||
    !deps.source ||
    !deps.sameHome ||
    !deps.isCurrent(trigger)
  ) {
    return undefined
  }
  if (!record) {
    return subject?.kind === 'terminal'
      ? {
          trigger,
          cutId: deps.cutId,
          source: deps.source,
          handle: undefined,
          group: agyQuotaGroup(subject.model)
        }
      : undefined
  }
  const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  const backend =
    handle?.agent === 'antigravity' && handle.transport === 'acp'
      ? readAgyConversationBackend(handle.resumeCursor)
      : undefined
  return backend?.auth === 'agy-login' &&
    handle?.agent === 'antigravity' &&
    handle.transport === 'acp'
    ? {
        trigger,
        cutId: deps.cutId,
        source: deps.source,
        handle,
        group: agyQuotaGroup(backend.model)
      }
    : undefined
}

/** Optional veto from a fresh cached reading: only a matching group bucket at 0 remaining vetoes. */
export function agyReadingVetoesGroup(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number
): boolean {
  return agyGroupSpentUntil(reading, group, now, staleMs) !== undefined
}
