import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount, useBotHostOrcaAccounts } from '@/lib/bot-host-orca-account'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  useWslHostServerFilesMissing,
  useWslHostsEnabled,
  wslHostsAvailable
} from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  isWslHostAccountSignedOut,
  WslHostLiveOrcaAccountNotice,
  WslHostOrcaAccountNoticeView,
  type WslHostOrcaAccountNoticeViewProps
} from '../settings/wsl/hosts/WslHostOrcaAccountNotice'

const EMPTY_DISTROS: PublicKnownRuntimeEnvironment[] = []

export type WslHostMobileAccountRowItem = Omit<WslHostOrcaAccountNoticeViewProps, 'variant'> & {
  id: string
  hostName: string
}

function GroupedCard(p: { count: number; children: React.ReactNode }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-testid="wsl-hosts-signed-out-mobile-notice"
      className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border"
    >
      {p.count >= 2 ? (
        <div className="bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          {t(
            'components.settings.wslHosts.account.mobileGroupHeader',
            'Sign in WSL hosts for direct phone access.'
          )}
        </div>
      ) : null}
      {p.children}
    </div>
  )
}

/** Presentational view for Settings → Mobile grouped signed-out WSL hosts card. */
export function WslHostsSignedOutMobileNoticeView(p: {
  items: readonly WslHostMobileAccountRowItem[]
}): React.JSX.Element | null {
  const signedOut = p.items.filter((item) => isWslHostAccountSignedOut(item.account))
  if (signedOut.length === 0) {
    return null
  }
  const variant = signedOut.length === 1 ? 'mobile-single' : 'mobile-group'
  return (
    <GroupedCard count={signedOut.length}>
      {signedOut.map(({ id, ...rest }) => (
        <WslHostOrcaAccountNoticeView key={id} {...rest} variant={variant} />
      ))}
    </GroupedCard>
  )
}

function AccountSub({ hostId }: { hostId: ExecutionHostId }): null {
  useBotHostOrcaAccount(hostId, true)
  return null
}

function ReadyDistrosNotice(p: {
  distros: readonly PublicKnownRuntimeEnvironment[]
}): React.JSX.Element {
  const hostIds = useMemo(() => p.distros.map((d) => toRuntimeExecutionHostId(d.id)), [p.distros])
  const accounts = useBotHostOrcaAccounts(hostIds)
  const signedOut = p.distros.flatMap((d, i) => {
    const account = accounts[i]
    return isWslHostAccountSignedOut(account) ? [{ d, hostId: hostIds[i], account }] : []
  })
  const variant = signedOut.length === 1 ? 'mobile-single' : 'mobile-group'
  return (
    <>
      {p.distros.map((d, i) => (
        <AccountSub key={d.id} hostId={hostIds[i]} />
      ))}
      {signedOut.length > 0 ? (
        <GroupedCard count={signedOut.length}>
          {signedOut.map(({ d, hostId, account }) => (
            <WslHostLiveOrcaAccountNotice
              key={d.id}
              hostId={hostId}
              hostName={d.name}
              account={account}
              variant={variant}
            />
          ))}
        </GroupedCard>
      ) : null}
    </>
  )
}

function ActiveMobileNotice(): React.JSX.Element | null {
  const enabled = useWslHostsEnabled()
  const serverFilesMissing = useWslHostServerFilesMissing()
  const active = enabled && !serverFilesMissing
  const readyDistros = useAppStoreFields(
    ['runtimeEnvironments', 'wslHostStatuses'],
    useShallow((s) =>
      active
        ? s.runtimeEnvironments.filter(
            (env) =>
              isWslHostRuntimeEnvironment(env) && s.wslHostStatuses[env.id]?.state === 'ready'
          )
        : EMPTY_DISTROS
    )
  )
  return readyDistros.length > 0 ? <ReadyDistrosNotice distros={readyDistros} /> : null
}

/** Settings → Mobile warning for ready managed WSL hosts that are signed out of Orca Relay. */
export function WslHostsSignedOutMobileNotice({
  visible
}: {
  visible: boolean
}): React.JSX.Element | null {
  return visible && wslHostsAvailable() ? <ActiveMobileNotice /> : null
}
