import { useEffect, useRef, type ReactNode } from 'react'
import { View } from 'react-native'
import type { AccountsSnapshot } from './accounts-snapshot'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { getProviderDisplayName } from '../../../src/shared/agent-usage/display/usage-provider-windows'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { hostRpcErrorText } from '../transport/rpc/rpc-refusal-message'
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
import { resolveAntigravityAccountView } from './antigravity-account-usage-view'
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
  onToast,
  addAccountRow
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
  addAccountRow: (provider: 'antigravity', accounts: readonly { id: string }[]) => ReactNode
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
    if (lastMissingReloadId.current !== missingActiveAccountId) {
      lastMissingReloadId.current = missingActiveAccountId
      reloadAntigravity()
    }
  }, [client, live, missingActiveAccountId, reloadAntigravity])

  if (!snapshot || !antigravityView) {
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
      onNotice({ title: failedTitle, message: hostRpcErrorText(e, t) })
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
        accountSwitch.replaceAntigravity(next, streamActiveId)
        onToast(antigravitySwitchedMessage(t, next, accountId))
      },
      antigravitySwitchFailedTitle(t)
    )

  // Without agy, or with agy on gcloud, there is no Google account to add, as desktop says.
  const agy = accountSwitch.antigravity
  const antigravityAddRow =
    agy && agy.agyInstalled !== false && !agy.agyAdcAuth
      ? addAccountRow('antigravity', agy.accounts)
      : null
  // Keep Antigravity in Other agents whenever the saved-account section does not render the live reading.
  const others = getOtherUsageProviders(snapshot).filter(
    (limits) => !(antigravityView.showsLiveInSection && limits.provider === 'antigravity')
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
        view={antigravityView}
        now={now}
        busyAccountId={busyAccountId}
        switchBlocked={switchBlocked}
        onSelect={selectAntigravity}
        addRow={antigravityAddRow}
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
