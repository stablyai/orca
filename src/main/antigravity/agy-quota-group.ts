import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { getOptionalEmailAccountInlineLabel } from '../../shared/agent-accounts/managed-account-display-names'
import { accountsAfterInOrder } from '../../shared/agent-accounts/next-account-in-order'
import { normalizeProviderAccountOrder } from '../../shared/agent-accounts/provider-account-order'
import { switchDestinationBlock } from '../../shared/agent-accounts/switch-destination'
import { cutCooldownResetAt } from '../../shared/settings/host-owned-settings'
import {
  isOnwardSwitchCutEligible,
  readHandledSwitchRoot
} from '../providers/accounts/automatic-switch-onward'
import { readAgyConversationBackend } from './agy-conversation-backend'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { antigravityOAuthGrant, storedAntigravityReading } from './native-account-usage-schema'
import { pickAutomaticSwitchSkipReason } from '../providers/accounts/automatic-switch-reason'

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
  `${accountId}:${group}`

export const isAgyAccountCoolingDown = (
  cooldowns: Readonly<Record<string, number>> | undefined,
  accountId: string,
  group: AgyQuotaGroup,
  now: number
): boolean => {
  const active = (g: AgyQuotaGroup) => (cooldowns?.[agyCooldownKey(accountId, g)] ?? 0) > now
  return Boolean(
    cooldowns &&
    (active('all') || (group === 'all' ? active('gemini') || active('3p') : active(group)))
  )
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
  for (const account of accountsAfterInOrder(ordered, vault.selectedAccountId)) {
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
    backups,
    noBackupReason: pickAutomaticSwitchSkipReason(flags)
  }
}

export function pickAgySwitchCandidate(
  backups: readonly { account: StoredAntigravityAccount }[],
  cooldowns: Readonly<Record<string, number>> | undefined,
  group: AgyQuotaGroup,
  target: RateLimitRuntimeTarget,
  now: number,
  staleMs: number
): { accountId: string; label: string } | undefined {
  for (const { account } of backups) {
    if (
      isAgyAccountCoolingDown(cooldowns, account.id, group, now) ||
      agyReadingVetoesGroup(storedAntigravityReading(account, target), group, now, staleMs)
    ) {
      continue
    }
    return {
      accountId: account.id,
      label: getOptionalEmailAccountInlineLabel(account, 'Google account')
    }
  }
  return undefined
}

type AgySwitchCutLike = {
  id: string
  record?: Pick<AgentSessionRecord, 'launchedAccount' | 'providerHandleChain' | 'accountHome'>
  subject?: { kind: 'terminal'; model?: string }
  cut: { chain: number; turnEndedAt: number; fence?: number; resetsAt?: number; turnItemId: string }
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
    (!onward && cutCooldownResetAt(cut, now) <= now) ||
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

export function collectAgyGroupResets<
  T extends Pick<AgySwitchCutLike, 'id' | 'record' | 'subject' | 'cut'>
>(
  cuts: readonly T[],
  source: string,
  group: AgyQuotaGroup,
  cutId: string,
  resetAt: number,
  now: number,
  deps: {
    isCurrent: (cut: T) => boolean
    launchAccountId: (cut: T) => string | undefined
    cutIdentity: (cut: T) => string
  }
) {
  const groupResets: Record<string, number> = {}
  const handledIds = [cutId]
  for (const other of cuts) {
    if (
      other.cut.chain !== 0 ||
      other.cut.turnEndedAt > now ||
      !deps.isCurrent(other) ||
      deps.launchAccountId(other) !== source
    ) {
      continue
    }
    const h = other.record
      ? agentSessionProviderHandleChainHead(other.record.providerHandleChain)?.handle
      : undefined
    const otherGroup = other.record
      ? h?.agent === 'antigravity' && h.transport === 'acp'
        ? agyQuotaGroup(readAgyConversationBackend(h.resumeCursor)?.model)
        : null
      : other.subject?.kind === 'terminal'
        ? agyQuotaGroup(other.subject.model)
        : null
    const otherReset = otherGroup ? cutCooldownResetAt(other.cut, now) : 0
    if (!otherGroup || otherReset <= now) {
      continue
    }
    if (otherGroup === group) {
      resetAt = Math.max(resetAt, otherReset)
      handledIds.push(deps.cutIdentity(other))
    } else {
      const key = agyCooldownKey(source, otherGroup)
      groupResets[key] = Math.max(groupResets[key] ?? 0, otherReset)
    }
  }
  return { resetAt, handledIds, groupResets }
}

/** Optional veto from a fresh cached reading: only a matching group bucket at 0 remaining vetoes. */
export function agyReadingVetoesGroup(
  reading: ProviderRateLimits | null | undefined,
  group: AgyQuotaGroup,
  now: number,
  staleMs: number
): boolean {
  return !reading ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.extraUsage?.enabled ||
    now - reading.updatedAt > staleMs ||
    !reading.buckets?.length
    ? false
    : reading.buckets.some((bucket) => {
        const matches =
          group === 'all' ||
          (bucket.id
            ? bucket.id.startsWith(`${group}-`)
            : group === 'gemini'
              ? /^gemini\b/i.test(bucket.group ?? '')
              : Boolean(bucket.group && !/^gemini\b/i.test(bucket.group)))
        return (
          matches &&
          bucket.usedPercent >= 100 &&
          (bucket.resetsAt === null || bucket.resetsAt > now)
        )
      })
}
