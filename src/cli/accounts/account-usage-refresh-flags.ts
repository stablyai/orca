import {
  ExplicitUsageRefreshProvider,
  type ExplicitUsageRefreshProvider as ExplicitUsageRefreshProviderType
} from '../../shared/rpc-contract/accounts/accounts-params'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export type AccountListUsageRefreshOptions = {
  refreshProvider?: ExplicitUsageRefreshProviderType
  allowMuseQuotaProbe?: boolean
}

export function parseAccountListUsageRefreshFlags(
  flags: Map<string, string | boolean>
): AccountListUsageRefreshOptions {
  const rawProvider = getOptionalStringFlag(flags, 'refresh-provider')
  const allowMuseProbe = flags.get('allow-muse-probe') === true
  if (flags.has('agent') && (rawProvider !== undefined || flags.has('allow-muse-probe'))) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Usage refresh flags cannot be combined with --agent.'
    )
  }
  if (flags.has('allow-muse-probe') && flags.get('allow-muse-probe') !== true) {
    throw new RuntimeClientError('invalid_argument', '--allow-muse-probe does not take a value.')
  }
  if (rawProvider === undefined) {
    if (allowMuseProbe) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--allow-muse-probe requires `--refresh-provider muse`.'
      )
    }
    return {}
  }
  const parsed = ExplicitUsageRefreshProvider.safeParse(rawProvider)
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Unsupported --refresh-provider "${rawProvider}".`
    )
  }
  if (allowMuseProbe && parsed.data !== 'muse') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--allow-muse-probe can only be used with `--refresh-provider muse`.'
    )
  }
  return {
    refreshProvider: parsed.data,
    ...(allowMuseProbe ? { allowMuseQuotaProbe: true } : {})
  }
}
