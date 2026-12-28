// Settings › Orca Account with a server picked: the account that server runs as, and its sign-in.
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount, useBotHostOrcaAccountSettled } from '@/lib/bot-host-orca-account'
import { useHostBots } from '@/lib/bot-catalog'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { BotHostSignInControl } from '../../../bots/connectors/BotConnectorsHostNotice'
import { useBotHostLabel } from '../../../bots/hosts/use-bot-host-label'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { OrcaAccountServerStatus } from '../../../../../../shared/orca-account-server-sign-in'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { accountStatusCopy, OrcaAccountHeader } from './OrcaAccountSettingsPane'
import { LinkedAccountsSettings } from './LinkedAccountsSettings'

const PROFILE_STATE = {
  'signed-in': 'connected',
  'signed-out': 'local',
  'reconnect-required': 'reconnect-required',
  unconfigured: 'unconfigured'
} as const satisfies Record<OrcaAccountServerStatus['state'], string>

export function ServerOrcaAccountPane({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostId = toRuntimeExecutionHostId(environmentId)
  const host =
    useBotHostLabel(hostId) ??
    t('components.settings.notifications.server.fallbackHost', 'this server')
  const isWslHost = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    runtimeEnvironments.some((env) => env.id === environmentId && isWslHostRuntimeEnvironment(env))
  )
  const wslState = useAppStoreEntry('wslHostStatuses', environmentId, (entry) => entry?.state)
  const wslReady = wslState === 'ready'
  const wslConnecting = wslState === 'connecting' || wslState === 'reconnecting'
  // Never wake a stopped WSL distro just to inspect its account status or bots.
  const canRead = !isWslHost || wslReady
  const account = useBotHostOrcaAccount(hostId, canRead)
  const settled = useBotHostOrcaAccountSettled(hostId)
  // Remote servers open sign-in in a bot workspace; managed WSL hosts use this computer's browser.
  const hasBots = useHostBots(hostId, canRead && !isWslHost).length > 0
  const cantSave =
    account && account.state !== 'signed-in' && account.storage.kind === 'refused'
      ? account.storage.reason
      : null
  const line = !canRead
    ? wslConnecting
      ? t('components.settings.orcaAccount.server.wslConnecting', 'Connecting to {{host}}…', {
          host
        })
      : t(
          'components.settings.orcaAccount.server.wslNotConnected',
          'Connect {{host}} in Settings → Remote Orca servers to view or sign in its Orca account.',
          { host }
        )
    : !account
      ? settled
        ? t(
            'components.settings.orcaAccount.server.unread',
            'Can’t read {{host}}’s Orca account. Update or reconnect {{host}}.',
            { host }
          )
        : accountStatusCopy(undefined, undefined, t)
      : cantSave !== null
        ? t('bots.host.notice.cantSave', '{{host}} can’t save an Orca sign-in: {{reason}}', {
            host,
            reason: cantSave
          })
        : accountStatusCopy(PROFILE_STATE[account.state], account.email, t)
  const canSignIn =
    canRead &&
    cantSave === null &&
    (account?.state === 'signed-out' || account?.state === 'reconnect-required')
  return (
    <>
      <SettingsGroup bodyClassName="py-4">
        <OrcaAccountHeader
          name={canRead ? account?.displayName : undefined}
          email={canRead && account?.state === 'signed-in' ? account.email : undefined}
          line={line}
        >
          {canSignIn && (hasBots || isWslHost) ? (
            <BotHostSignInControl
              hostId={hostId}
              host={host}
              bot={null}
              label={
                account.state === 'signed-out'
                  ? t('bots.host.signIn.start', 'Sign in on {{host}}', { host })
                  : t('bots.host.signIn.again', 'Sign {{host}} in again', { host })
              }
              firstSignIn={account.state === 'signed-out'}
            />
          ) : canSignIn ? (
            <p className="basis-full text-xs text-muted-foreground">
              {t(
                'components.settings.orcaAccount.server.signInThere',
                'Run `orca auth login` on {{host}} to sign it in.',
                { host }
              )}
            </p>
          ) : null}
        </OrcaAccountHeader>
      </SettingsGroup>
      {canRead && account?.state === 'signed-in' ? (
        <LinkedAccountsSettings hostId={hostId} hostName={host} />
      ) : null}
    </>
  )
}
