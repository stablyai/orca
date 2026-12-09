import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { getOptionalEmailAccountInlineLabel } from '../../shared/agent-accounts/managed-account-display-names'
import { accountsAfterInOrder } from '../../shared/agent-accounts/next-account-in-order'
import { normalizeProviderAccountOrder } from '../../shared/agent-accounts/provider-account-order'
import { cutCooldownResetAt } from '../../shared/settings/host-owned-settings'
import { isOnwardSwitchCutEligible } from '../providers/accounts/automatic-switch-onward'
import { readAgyConversationBackend } from './agy-conversation-backend'
import type { AntigravityAccountVault, StoredAntigravityAccount } from './native-account-store'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { antigravityOAuthGrant, storedAntigravityReading } from './native-account-usage-schema'
import { pickAutomaticSwitchSkipReason } from '../providers/accounts/automatic-switch-reason'

export type AgyQuotaGroup = 'gemini' | '3p' | 'all'

/** Maps an Antigravity model id to its shared quota group; unknown models cool all groups. */
export function agyQuotaGroup(model?: string): AgyQuotaGroup {
  const id = model?.trim()
  if (!id) {
    return 'all'
  }
  if (/^(?:google\/)?(?:gemini|gemma)-|^tab_/i.test(id)) {
    return 'gemini'
  }
  if (/^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i.test(id)) {
    return '3p'
  }
  return 'all'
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
  if (cache && sessionId) {
    const cached = cache.get(sessionId)
    if (cached && cached.cursor === cursor) {
      return cached.group
    }
  }
  const group = agyQuotaGroup(readAgyConversationBackend(cursor)?.model)
  if (cache && sessionId) {
    cache.set(sessionId, { cursor, group })
  }
  return group
}

export function agyCooldownKey(accountId: string, group: AgyQuotaGroup): string {
  return `${accountId}:${group}`
}

export function isAgyAccountCoolingDown(
  cooldowns: Readonly<Record<string, number>> | undefined,
  accountId: string,
  group: AgyQuotaGroup,
  now: number
): boolean {
  if (!cooldowns) {
    return false
  }
  if ((cooldowns[agyCooldownKey(accountId, 'all')] ?? 0) > now) {
    return true
  }
  if (group === 'all') {
    return (
      (cooldowns[agyCooldownKey(accountId, 'gemini')] ?? 0) > now ||
      (cooldowns[agyCooldownKey(accountId, '3p')] ?? 0) > now
    )
  }
  return (cooldowns[agyCooldownKey(accountId, group)] ?? 0) > now
}

export function isAgyCredentialSignedIn(
  parsed: Pick<AntigravityNativeCredential, 'refreshToken' | 'accessTokenExpiresAt'>,
  now: number
): boolean {
  return (
    Boolean(parsed.refreshToken) ||
    parsed.accessTokenExpiresAt === null ||
    parsed.accessTokenExpiresAt > now
  )
}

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
    if (paused.has(account.id)) {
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
  const noBackupReason = pickAutomaticSwitchSkipReason(flags)
  return {
    selectedAccountId: vault.selectedAccountId,
    selected: source,
    accountCount: vault.accounts.length,
    backups,
    noBackupReason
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
    if (isAgyAccountCoolingDown(cooldowns, account.id, group, now)) {
      continue
    }
    if (agyReadingVetoesGroup(storedAntigravityReading(account, target), group, now, staleMs)) {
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
  record: Pick<AgentSessionRecord, 'launchedAccount' | 'providerHandleChain' | 'accountHome'>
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
  const { cut, record, onward } = trigger
  const handledOk = onward
    ? isOnwardSwitchCutEligible(handled, deps.cutId, onward.accountId)
    : !handled.has(deps.cutId)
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
  const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  const resumable = handle?.agent === 'antigravity' && handle.transport === 'acp'
  const backend = resumable ? readAgyConversationBackend(handle.resumeCursor) : undefined
  if (!resumable || backend?.auth !== 'agy-login') {
    return undefined
  }
  return {
    trigger,
    cutId: deps.cutId,
    source: deps.source,
    handle,
    group: agyQuotaGroup(backend.model)
  }
}

export function collectAgyGroupResets<T extends Pick<AgySwitchCutLike, 'id' | 'record' | 'cut'>>(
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
    const h = agentSessionProviderHandleChainHead(other.record.providerHandleChain)?.handle
    if (h?.agent !== 'antigravity' || h.transport !== 'acp') {
      continue
    }
    const otherGroup = agyQuotaGroup(readAgyConversationBackend(h.resumeCursor)?.model)
    const otherReset = cutCooldownResetAt(other.cut, now)
    if (otherReset <= now) {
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
  if (
    !reading ||
    reading.status !== 'ok' ||
    reading.error !== null ||
    reading.extraUsage?.enabled ||
    now - reading.updatedAt > staleMs ||
    !reading.buckets?.length
  ) {
    return false
  }
  return reading.buckets.some((bucket) => {
    const matches =
      group === 'all'
        ? true
        : bucket.id
          ? bucket.id.startsWith(`${group}-`)
          : group === 'gemini'
            ? /^gemini\b/i.test(bucket.group ?? '')
            : Boolean(bucket.group && !/^gemini\b/i.test(bucket.group))
    return (
      matches && bucket.usedPercent >= 100 && (bucket.resetsAt === null || bucket.resetsAt > now)
    )
  })
}
