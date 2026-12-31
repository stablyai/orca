import type { AntigravityAccountRenameResult } from '#shared/agent-accounts/antigravity/antigravity-account-types'
import { AntigravityAccountRenameParams } from '#shared/rpc-contract/accounts/antigravity-accounts-params'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../../wsl/discovery/wsl-default-distro'
import { defineMethod } from '../../core'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

export const antigravityAccountRenameMethod = defineMethod({
  name: 'accounts.antigravityRename',
  permission: 'accounts-admin',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: AntigravityAccountRenameParams,
  handler: async (
    { target, accountId, displayName },
    { runtime }
  ): Promise<AntigravityAccountRenameResult> => {
    const service = await getAntigravityAccountService(target)
    const renamed = await service.renameAccount(accountId, displayName)
    runtime.parts.host.accounts
      .usageRateLimits()
      ?.updateAntigravityAccountDisplayName(target, renamed.accountId, renamed.displayName)
    if (target.runtime === 'wsl') {
      const trimmed = target.wslDistro?.trim()
      const resolved =
        trimmed || (await resolveWslDefaultDistro().catch(() => UNRESOLVED_WSL_DEFAULT))
      if (typeof resolved === 'string' && resolved) {
        return { ...renamed, resolvedWslDistro: resolved } satisfies AddedReplyField<
          AntigravityAccountRenameResult,
          'resolvedWslDistro'
        >
      }
    }
    return renamed
  }
})
