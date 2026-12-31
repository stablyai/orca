import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  isSoftUsageCapProvider,
  SOFT_USAGE_CAP_MAX_PERCENT,
  SOFT_USAGE_CAP_MIN_PERCENT,
  type AccountSoftUsageCap,
  type SoftUsageCapProvider,
  type SoftUsageCaps
} from '../../shared/settings/soft-usage-caps'
import { readAccountFlag, readAgentFlag, resolveSavedAgentAccountId } from './account-selection'

const SOFT_CAP_AGENT_HINT =
  'Soft usage caps are supported only for --agent claude, codex, or antigravity.'

function parseCapPercentFlag(
  flagName: '--session' | '--weekly',
  raw: unknown
): number | null | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Missing a value for ${flagName}. Pass an integer between ${SOFT_USAGE_CAP_MIN_PERCENT} and ${SOFT_USAGE_CAP_MAX_PERCENT}, or "off".`
    )
  }
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'off' || normalized === 'none' || normalized === 'clear') {
    return null
  }
  if (!/^\d+$/.test(normalized)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid ${flagName} "${raw}". Use an integer between ${SOFT_USAGE_CAP_MIN_PERCENT} and ${SOFT_USAGE_CAP_MAX_PERCENT}, or "off".`
    )
  }
  const parsed = Number.parseInt(normalized, 10)
  if (parsed < SOFT_USAGE_CAP_MIN_PERCENT || parsed > SOFT_USAGE_CAP_MAX_PERCENT) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid ${flagName} "${raw}". Soft usage cap must be between ${SOFT_USAGE_CAP_MIN_PERCENT} and ${SOFT_USAGE_CAP_MAX_PERCENT}.`
    )
  }
  return parsed
}

function formatCapParts(cap: AccountSoftUsageCap | null | undefined): string {
  if (!cap) {
    return 'none (100%)'
  }
  const parts: string[] = []
  if (cap.sessionPercent !== undefined) {
    parts.push(`5h ${cap.sessionPercent}%`)
  }
  if (cap.weeklyPercent !== undefined) {
    parts.push(`weekly ${cap.weeklyPercent}%`)
  }
  return parts.length > 0 ? parts.join(', ') : 'none (100%)'
}

function formatCapsSnapshot(caps: SoftUsageCaps): string {
  const lines: string[] = []
  for (const [provider, accounts] of Object.entries(caps)) {
    if (!accounts) {
      continue
    }
    for (const [accountId, cap] of Object.entries(accounts)) {
      lines.push(`  ${provider}  ${accountId}  ${formatCapParts(cap)}`)
    }
  }
  if (lines.length === 0) {
    return 'No soft usage caps configured (all accounts use the default 100% limit).'
  }
  return `Soft usage caps:\n${lines.join('\n')}`
}

function readOptionalSoftCapAgentFlag(ctx: HandlerContext): SoftUsageCapProvider | undefined {
  const raw = ctx.flags.get('agent')
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw !== 'string' || !isSoftUsageCapProvider(raw)) {
    throw new RuntimeClientError('invalid_argument', SOFT_CAP_AGENT_HINT)
  }
  return raw
}

function readSoftCapAgentFlag(ctx: HandlerContext): SoftUsageCapProvider {
  const raw = ctx.flags.get('agent')
  if (typeof raw !== 'string' || !isSoftUsageCapProvider(raw)) {
    throw new RuntimeClientError('invalid_argument', SOFT_CAP_AGENT_HINT)
  }
  return raw
}

export async function manageAccountSoftCap(ctx: HandlerContext): Promise<void> {
  const clear = ctx.flags.get('clear') === true
  const sessionPercent = parseCapPercentFlag('--session', ctx.flags.get('session'))
  const weeklyPercent = parseCapPercentFlag('--weekly', ctx.flags.get('weekly'))
  const isMutation = clear || sessionPercent !== undefined || weeklyPercent !== undefined

  if (!isMutation) {
    const provider = readOptionalSoftCapAgentFlag(ctx)
    const response = await ctx.client.call(
      'accounts.getSoftUsageCaps',
      provider ? { provider } : {}
    )
    const accountFlag = ctx.flags.get('account')
    if (accountFlag !== undefined) {
      const agent = readSoftCapAgentFlag(ctx)
      const query = readAccountFlag(ctx)
      const { id } = await resolveSavedAgentAccountId(
        ctx,
        agent,
        query,
        'System credentials do not support soft usage caps; pass a saved account from `orca account list`.'
      )
      const cap = response.result.softUsageCaps[agent]?.[id] ?? null
      printResult(
        { ...response, result: { provider: agent, accountId: id, cap } },
        ctx.json,
        () => `${agent} ${id}: ${formatCapParts(cap)}`
      )
      return
    }
    printResult(response, ctx.json, (result) => formatCapsSnapshot(result.softUsageCaps))
    return
  }

  if (clear && (sessionPercent !== undefined || weeklyPercent !== undefined)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Cannot combine --clear with --session or --weekly.'
    )
  }
  const agent = readSoftCapAgentFlag(ctx)
  const query = readAccountFlag(ctx)
  const { id, label } = await resolveSavedAgentAccountId(
    ctx,
    agent,
    query,
    'System credentials do not support soft usage caps; pass a saved account from `orca account list`.'
  )
  const response = await ctx.client.call('accounts.setSoftUsageCap', {
    provider: agent,
    accountId: id,
    ...(clear ? { clear: true as const } : {}),
    ...(sessionPercent !== undefined ? { sessionPercent } : {}),
    ...(weeklyPercent !== undefined ? { weeklyPercent } : {})
  })
  printResult(response, ctx.json, (result) =>
    result.cap
      ? `Set ${label} soft usage cap for ${result.accountId}: ${formatCapParts(result.cap)}`
      : `Cleared ${label} soft usage cap for ${result.accountId}.`
  )
}

export async function setAccountPaused(ctx: HandlerContext, paused: boolean): Promise<void> {
  const agent = readAgentFlag(ctx)
  const query = readAccountFlag(ctx)
  const { id, label } = await resolveSavedAgentAccountId(
    ctx,
    agent,
    query,
    'System credentials cannot be paused; pass a saved account from `orca account list`.'
  )
  const response = await ctx.client.call('accounts.setPaused', {
    provider: agent,
    accountId: id,
    paused
  })
  printResult(response, ctx.json, (result) =>
    result.paused
      ? `Paused ${label} account ${result.accountId} from automatic switching.`
      : `Resumed ${label} account ${result.accountId} for automatic switching.`
  )
}
