import type { CodexAutomaticResetKind } from '../../../../src/shared/agent-accounts/codex/codex-automatic-reset-policy'
import { useState } from 'react'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { AccountsSnapshot } from '../accounts-snapshot'
import { getCodexResetCreditOutcomeCopy } from './codex-reset-credit'

export function CodexAutomaticResetSetting({
  account,
  policy = 'expiry',
  client,
  disabled,
  onSaved,
  onError
}: {
  account: AccountsSnapshot['codex']['accounts'][number] | undefined
  policy?: CodexAutomaticResetKind
  client: RpcClient | null
  disabled: boolean
  onSaved: (
    accountId: string,
    accountRevision: number,
    enabled: boolean,
    policy: CodexAutomaticResetKind
  ) => void
  onError: (error: { title: string; message: string }) => void
}) {
  const t = useMobileTranslation()
  const [saving, setSaving] = useState(false)
  const field = policy === 'expiry' ? 'autoUseExpiringReset' : 'autoUseResetOnLowQuota'
  if (!account || !client || typeof account[field] !== 'boolean') {
    return null
  }
  const title =
    policy === 'expiry'
      ? t('accounts.screen.autoUseExpiringReset', 'Use expiring free resets automatically')
      : t('accounts.screen.autoUseLowQuotaReset', 'Use a free reset at 3% remaining')
  const status = account[field]
    ? policy === 'expiry'
      ? account.expiringResetStatus
      : account.lowQuotaResetStatus
    : undefined
  const result =
    status === 'retrying'
      ? t(
          'accounts.screen.autoResetUnconfirmed',
          'The last automatic attempt could not be verified.'
        )
      : status === 'offerChanged'
        ? t('accounts.screen.autoResetOfferChanged', 'The free reset is no longer available.')
        : status
          ? getCodexResetCreditOutcomeCopy(status, t).title
          : null
  return (
    <ListRow
      title={title}
      wrapTitle
      subtitle={
        result ??
        (policy === 'expiry'
          ? t(
              'accounts.screen.autoUseExpiringResetDescription',
              'Uses a free reset in its last 30 minutes while this account is active.'
            )
          : t(
              'accounts.screen.autoUseLowQuotaResetDescription',
              'While this account is selected, uses a free reset when its session or weekly limit has 3% or less remaining.'
            ))
      }
      accessory={
        <MobileSwitch
          value={account[field] === true}
          disabled={disabled || saving}
          accessibilityLabel={title}
          onValueChange={(enabled) => {
            setSaving(true)
            void (async () => {
              const connectedAt = client.getLastConnectedAt()
              try {
                const reply = await client.sendRequest('accounts.setCodexAutoUseExpiringReset', {
                  accountId: account.id,
                  enabled,
                  ...(policy === 'low-quota' ? { policy } : {})
                })
                if (!reply.ok) {
                  throw new Error(reply.error.message)
                }
                if (client.getLastConnectedAt() === connectedAt) {
                  onSaved(account.id, account.updatedAt, enabled, policy)
                }
              } catch (error) {
                onError({
                  title: t(
                    'accounts.screen.autoResetChangeFailed',
                    'Could not change the reset setting'
                  ),
                  message: error instanceof Error ? error.message : String(error)
                })
              } finally {
                setSaving(false)
              }
            })()
          }}
        />
      }
    />
  )
}
