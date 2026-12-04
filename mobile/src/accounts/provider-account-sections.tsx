import { View } from 'react-native'
import { ProviderRateLimitsSchema, type AccountsSnapshot } from './accounts-snapshot'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { getProviderDisplayName } from '../../../src/shared/agent-usage/display/usage-provider-windows'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { ProviderUsageWindows } from './ProviderUsageWindows'
import { UsageStatusNote } from './usage/UsageStatusNote'
import { getOtherUsageProviders } from './usage/usage-selectors'
import {
  ManagedDataAccountSection,
  managedDataBusyId,
  type ManagedDataProvider
} from './managed-data-account-section'
import {
  AntigravityAccountSection,
  antigravityBusyId,
  useProviderAccountSwitch
} from './antigravity-account-section'
import { selectDataAccount } from './provider-account-operations'
import {
  antigravitySwitchedMessage,
  antigravitySwitchFailedTitle,
  requestAntigravitySelect
} from './antigravity-account-switch'
import { triggerError } from '../platform/haptics/haptics'

/** The sections after Claude and Codex: OpenCode and Devin profiles, saved Antigravity accounts, and every other provider's usage. */
export function ProviderAccountSections({
  client,
  live,
  snapshot,
  now,
  reloadKey,
  busyAccountId,
  switchBlocked,
  onBusyAccountId,
  onSwitched,
  onNotice,
  onToast
}: {
  client: RpcClient | null
  live: boolean
  snapshot: AccountsSnapshot | null
  now: number
  reloadKey: number
  busyAccountId: string | null
  switchBlocked: boolean
  onBusyAccountId: (id: string | null) => void
  onSwitched: () => Promise<void>
  onNotice: (notice: { title: string; message: string }) => void
  onToast: (message: string) => void
}) {
  const t = useMobileTranslation()
  const accountSwitch = useProviderAccountSwitch(client, live, reloadKey)
  if (!snapshot) {
    return null
  }

  const runSwitch = async (
    busyId: string,
    run: (client: RpcClient) => Promise<void>,
    failedTitle = t('accounts.screen.switchFailed', 'Could not switch account')
  ) => {
    if (!client) {
      return
    }
    onBusyAccountId(busyId)
    try {
      await run(client)
      await onSwitched()
    } catch (e) {
      triggerError()
      onNotice({
        title: failedTitle,
        message: e instanceof Error ? e.message : String(e)
      })
    } finally {
      onBusyAccountId(null)
    }
  }
  const selectManagedData = (provider: ManagedDataProvider, accountId: string | null) =>
    void runSwitch(managedDataBusyId(provider, accountId), async (rpc) => {
      selectDataAccount.interpret(await selectDataAccount.request(rpc, { provider, accountId }))
    })
  const selectAntigravity = (accountId: string) =>
    void runSwitch(
      antigravityBusyId(accountId),
      async (rpc) => {
        const next = await requestAntigravitySelect(rpc, accountId)
        accountSwitch.replaceAntigravity(next)
        onToast(antigravitySwitchedMessage(t, next, accountId))
      },
      antigravitySwitchFailedTitle(t)
    )

  const hasAntigravitySection = Boolean(
    accountSwitch.antigravity && accountSwitch.antigravity.accounts.length > 0
  )
  // Mobile manages only host Antigravity accounts; never show WSL usage under a host row.
  const isHostAntigravityUsage = snapshot.rateLimits.antigravityTarget.runtime === 'host'
  const parsedAntigravityLive = ProviderRateLimitsSchema.safeParse(
    snapshot.rateLimits['antigravity']
  )
  const antigravityLiveUsage =
    isHostAntigravityUsage &&
    parsedAntigravityLive.success &&
    parsedAntigravityLive.data.provider === 'antigravity'
      ? parsedAntigravityLive.data
      : null
  const antigravitySectionShowsLive =
    hasAntigravitySection &&
    isHostAntigravityUsage &&
    accountSwitch.antigravity?.activeAccountId !== null
  // Keep Antigravity in Other agents when live usage is for WSL or no saved account is active.
  const others = getOtherUsageProviders(snapshot).filter(
    (limits) => !(antigravitySectionShowsLive && limits.provider === 'antigravity')
  )
  return (
    <>
      {accountSwitch.supported
        ? (['opencode', 'devin'] as const).map((provider) => (
            <ManagedDataAccountSection
              key={provider}
              provider={provider}
              snapshot={snapshot}
              busyAccountId={busyAccountId}
              switchBlocked={switchBlocked}
              onSelect={selectManagedData}
            />
          ))
        : null}
      <AntigravityAccountSection
        state={accountSwitch.antigravity}
        liveUsage={antigravityLiveUsage}
        cachedAccounts={
          isHostAntigravityUsage ? (snapshot.rateLimits.antigravityAccounts ?? []) : []
        }
        now={now}
        busyAccountId={busyAccountId}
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
