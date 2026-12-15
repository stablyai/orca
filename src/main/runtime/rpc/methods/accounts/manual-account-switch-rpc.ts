import type {
  ManualAccountSwitchClientMode,
  ManualAccountSwitchResult
} from '../../../../../shared/agent-accounts/manual-account-switch-types'
import {
  dismissAutomaticAccountSwitchCuts,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import { withStagedManualAccountSwitch } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-outgrown-child'
import { hostSelectionId } from '../../../../providers/accounts/host-account-mutation-queue'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'

export const rpcInitiatorId = (ctx: RpcContext): string =>
  ctx.connectionId ?? (ctx.caller ? rpcCallerOperationKey(ctx.caller) : (ctx.clientKind ?? 'local'))

export const dismissProviderLimitFloor = (
  runtime: Pick<OrcaRuntimeService, 'requireStore'>,
  provider: AutomaticAccountSwitchProvider
): void => {
  const store = runtime.requireStore?.()
  const settings = store?.getSettings()
  if (settings) {
    store?.updateSettings?.(dismissAutomaticAccountSwitchCuts(settings, [provider]))
  }
}

export async function runStagedManualAccountSelect<
  T extends { activeAccountId: string | null }
>(input: {
  ctx: RpcContext
  provider: AutomaticAccountSwitchProvider
  mode: ManualAccountSwitchClientMode
  previousAccountId: string | null
  select: () => Promise<T>
  resolveLabel: (state: T) => string
  dismissLimitFloor?: boolean
}): Promise<T & { manualSwitch: ManualAccountSwitchResult }> {
  const state = await withStagedManualAccountSwitch(input.provider, input.select)
  let dismissed = false
  const dismiss = () => {
    if (!dismissed && input.dismissLimitFloor) {
      dismissed = true
      dismissProviderLimitFloor(input.ctx.runtime, input.provider)
    }
  }
  const manualSwitch = await input.ctx.runtime
    .getManualAccountSwitchHandler()
    .handleCommittedSelection({
      provider: input.provider,
      previousAccountId: input.previousAccountId,
      targetAccountId: state.activeAccountId,
      targetLabel: input.resolveLabel(state),
      mode: input.mode,
      initiatorId: rpcInitiatorId(input.ctx),
      ...(input.dismissLimitFloor && { beforeDismissLimitFloor: dismiss })
    })
  dismiss()
  return { ...state, manualSwitch }
}

export const answerManualAccountSwitchRpc = (
  runtime: OrcaRuntimeService,
  params: Parameters<
    ReturnType<OrcaRuntimeService['getManualAccountSwitchHandler']>['answerRunningSessions']
  >[0],
  ctx: RpcContext
) => runtime.getManualAccountSwitchHandler().answerRunningSessions(params, rpcInitiatorId(ctx))

const managedLabel = (
  accounts: readonly { id: string; displayName?: string; email?: string }[],
  activeId: string | null
): string => {
  const a = accounts.find((c) => c.id === activeId)
  return a?.displayName ?? a?.email ?? 'System default'
}

export const selectManagedAccountRpc = <
  T extends {
    activeAccountId: string | null
    accounts: readonly { id: string; displayName?: string; email?: string }[]
  }
>(
  provider: 'claude' | 'codex',
  mode: ManualAccountSwitchClientMode | undefined,
  ctx: RpcContext,
  select: () => Promise<T>
) =>
  mode
    ? runStagedManualAccountSelect({
        ctx,
        provider,
        mode,
        previousAccountId: hostSelectionId(provider, ctx.runtime.requireStore().getSettings()),
        select,
        resolveLabel: (s) => managedLabel(s.accounts, s.activeAccountId)
      })
    : select()
