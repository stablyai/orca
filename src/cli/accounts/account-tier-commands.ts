import {
  getOptionalJsonFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { AccountTiersSnapshot } from '../../shared/agent-accounts/account-tier-snapshot'
import {
  AccountTiersSchema,
  TierProviderSchema
} from '../../shared/settings/provider-account-tiers'

function tierProvider(raw: string | undefined) {
  if (raw === undefined) {
    return undefined
  }
  const parsed = TierProviderSchema.safeParse(raw)
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --provider claude, codex, or antigravity.'
    )
  }
  return parsed.data
}

function readConfig(flags: HandlerContext['flags']) {
  const config = getOptionalJsonFlag(flags, 'config')
  try {
    return AccountTiersSchema.parse(JSON.parse(config ?? 'null'))
  } catch {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --config with a JSON object containing tiers and accountTier.'
    )
  }
}

function formatTiers(snapshot: AccountTiersSnapshot): string {
  return Object.entries(snapshot)
    .map(([provider, settings]) =>
      [
        `${provider} · reserve ${settings.reserveAllowed ? 'on' : 'off'}`,
        ...settings.burn.map(
          ({ tier, usable, total, weeklyUsedPercent, nextResetAt, orderBreach }) =>
            [
              tier?.name ?? 'Unassigned',
              tier?.reserve ? 'reserve' : null,
              `${usable} of ${total} usable`,
              weeklyUsedPercent === null ? null : `week ${weeklyUsedPercent}% used`,
              nextResetAt === null ? null : `next reset ${new Date(nextResetAt).toLocaleString()}`,
              orderBreach ? 'higher tier has room' : null
            ]
              .filter(Boolean)
              .join(' · ')
        ),
        ...(settings.tiers.length ? [] : ['No tiers configured'])
      ].join('\n')
    )
    .join('\n\n')
}

export const ACCOUNT_TIER_HANDLERS: Record<string, CommandHandler> = {
  'accounts tiers': async ({ client, flags, json }) => {
    const provider = tierProvider(getOptionalStringFlag(flags, 'provider'))
    printResult(
      await client.call<AccountTiersSnapshot>('accounts.tiers', { provider }),
      json,
      formatTiers
    )
  },
  'accounts tiers set': async ({ client, flags, json }) => {
    const provider = tierProvider(getRequiredStringFlag(flags, 'provider'))
    printResult(
      await client.call<AccountTiersSnapshot>('accounts.tiersSet', {
        provider,
        ...readConfig(flags)
      }),
      json,
      formatTiers
    )
  },
  'accounts tiers reserve': async ({ client, flags, json }) => {
    const provider = tierProvider(getRequiredStringFlag(flags, 'provider'))
    const allow = getRequiredStringFlag(flags, 'allow')
    if (allow !== 'on' && allow !== 'off') {
      throw new RuntimeClientError('invalid_argument', 'Use --allow on or --allow off.')
    }
    printResult(
      await client.call<AccountTiersSnapshot>('accounts.tiersReserve', {
        provider,
        allow: allow === 'on'
      }),
      json,
      formatTiers
    )
  }
}
