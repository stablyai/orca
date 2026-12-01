import { useState } from 'react'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { AccountsSnapshot } from '../accounts-snapshot'
import { getCodexResetCreditOutcomeCopy } from './codex-reset-credit'

export function CodexExpiringResetSetting({
  account,
  client,
  disabled,
  onSaved,
  onError
}: {
  account: AccountsSnapshot['codex']['accounts'][number] | undefined
  client: RpcClient | null
  disabled: boolean
  onSaved: (accountId: string, accountRevision: number, enabled: boolean) => void
  onError: (error: { title: string; message: string }) => void
}) {
  const t = useMobileTranslation()
  const [saving, setSaving] = useState(false)
  if (!account || !client || typeof account.autoUseExpiringReset !== 'boolean') {
    return null
  }
  const title = t('accounts.screen.autoUseExpiringReset', 'Use expiring free resets automatically')
  const status = account.autoUseExpiringReset ? account.expiringResetStatus : undefined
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
        t(
          'accounts.screen.autoUseExpiringResetDescription',
          'Uses a free reset in its last 30 minutes while this account is active.'
        )
      }
      accessory={
        <MobileSwitch
          value={account.autoUseExpiringReset}
          disabled={disabled || saving}
          accessibilityLabel={title}
          onValueChange={(enabled) => {
            setSaving(true)
            void (async () => {
              const connectedAt = client.getLastConnectedAt()
              try {
                const reply = await client.sendRequest('accounts.setCodexAutoUseExpiringReset', {
                  accountId: account.id,
                  enabled
                })
                if (!reply.ok) {
                  throw new Error(reply.error.message)
                }
                if (client.getLastConnectedAt() === connectedAt) {
                  onSaved(account.id, account.updatedAt, enabled)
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
