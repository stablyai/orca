import { useEffect, useLayoutEffect, useRef } from 'react'
import { View } from 'react-native'
import type { AccountsSnapshot } from './accounts-snapshot'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { ProviderUsageWindows } from './ProviderUsageWindows'
import { UsageStatusNote } from './usage/UsageStatusNote'
import { getOtherUsageProviders } from './usage/usage-selectors'
import { ManagedDataAccountSection, type ManagedDataProvider } from './managed-data-account-section'
import { AntigravityAccountSection, useProviderAccountSwitch } from './antigravity-account-section'
import type { AccountPicks, PickAccount } from './use-account-picks'
import { resolveAntigravityAccountView } from './antigravity-account-usage-view'
import { selectDataAccount } from './provider-account-operations'
import {
  antigravitySwitchedMessage,
  antigravitySwitchFailedTitle,
  requestAntigravitySelect
} from './antigravity-account-switch'
import { sendAccountPick } from './provider-account-select'

/** The sections after Claude and Codex: OpenCode and Devin profiles, saved Antigravity accounts, and every other provider's usage. */
export function ProviderAccountSections({
  client,
  live,
  snapshot,
  now,
  reloadKey,
  picks,
  switchBlocked,
  onPick,
  onToast
}: {
  client: RpcClient | null
  live: boolean
  snapshot: AccountsSnapshot | null
  now: number
  reloadKey: number
  picks: AccountPicks
  switchBlocked: boolean
  onPick: PickAccount
  onToast: (message: string) => void
}) {
  const t = useMobileTranslation()
  const accountSwitch = useProviderAccountSwitch(client, live, reloadKey)
  const { pendingSwitch, clearPendingSwitch, reloadAntigravity } = accountSwitch
  const antigravityView = snapshot
    ? resolveAntigravityAccountView({
        listedState: accountSwitch.antigravity,
        snapshot,
        pendingSwitch
      })
    : null
  const streamActiveId = antigravityView?.streamActiveId ?? null
  const missingActiveAccountId = antigravityView?.missingActiveAccountId ?? null
  const lastMissingReloadId = useRef<string | null>(null)
  // A pick that waited its turn is sent after the stream has moved on.
  const latestStreamActiveId = useRef(streamActiveId)
  useLayoutEffect(() => {
    latestStreamActiveId.current = streamActiveId
  }, [streamActiveId])

  useEffect(() => {
    if (
      pendingSwitch !== null &&
      (streamActiveId !== pendingSwitch.priorStreamActiveId ||
        streamActiveId === pendingSwitch.targetId)
    ) {
      clearPendingSwitch()
    }
  }, [clearPendingSwitch, pendingSwitch, streamActiveId])

  useEffect(() => {
    if (!client || !live || missingActiveAccountId === null) {
      lastMissingReloadId.current = null
      return
    }
    if (reloadAntigravity && lastMissingReloadId.current !== missingActiveAccountId) {
      lastMissingReloadId.current = missingActiveAccountId
      reloadAntigravity()
    }
  }, [client, live, missingActiveAccountId, reloadAntigravity])

  if (!snapshot || !antigravityView) {
    return null
  }

  const selectManagedData = (provider: ManagedDataProvider, accountId: string | null) => {
    if (client) {
      onPick(provider, accountId, async () => {
        const pick = () => selectDataAccount.request(client, { provider, accountId })
        selectDataAccount.interpret(await sendAccountPick(client, provider, pick))
      })
    }
  }
  const selectAntigravity = (accountId: string) => {
    if (client) {
      onPick(
        'antigravity',
        accountId,
        async () => {
          const next = await sendAccountPick(client, 'antigravity', () =>
            requestAntigravitySelect(client, accountId)
          )
          accountSwitch.replaceAntigravity(next, latestStreamActiveId.current)
          onToast(antigravitySwitchedMessage(t, next, accountId))
        },
        antigravitySwitchFailedTitle(t)
      )
    }
  }

  // Keep Antigravity in Other agents whenever the saved-account section does not render the live reading.
  const others = getOtherUsageProviders(snapshot).filter(
    (limits) => !(antigravityView.showsLiveInSection && limits.provider === 'antigravity')
  )
  return (
    <>
      {accountSwitch.supported
        ? (['opencode', 'devin', 'muse'] as const).map((provider) => (
            <ManagedDataAccountSection
              key={provider}
              provider={provider}
              snapshot={snapshot}
              picked={picks.get(provider)}
              switchBlocked={switchBlocked}
              onSelect={selectManagedData}
            />
          ))
        : null}
      <AntigravityAccountSection
        view={antigravityView}
        now={now}
        picked={picks.get('antigravity')}
        switchBlocked={switchBlocked}
        onSelect={selectAntigravity}
      />
      {/* Usage only; these accounts are managed on desktop. */}
      {others.length > 0 ? (
        <View>
          <SectionHeader title={t('accounts.screen.otherAgents', 'Other agents')} />
          <ListGroup>
            {others.map((limits) => (
              <ListRow
                key={limits.provider}
                title={getProviderDisplayName(limits.provider)}
                leading={<MobileAgentIcon agentId={limits.provider} size={16} />}
                detail={
                  <>
                    <ProviderUsageWindows limits={limits} now={now} />
                    <UsageStatusNote limits={limits} />
                  </>
                }
              />
            ))}
          </ListGroup>
        </View>
      ) : null}
    </>
  )
}
