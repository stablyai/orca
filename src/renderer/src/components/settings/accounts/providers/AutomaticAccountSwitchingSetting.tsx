import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useEffect, useId, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { indexPausedAccounts } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { onAutomaticAccountSwitchChanged } from '@/app-shell/ipc-events/runtime-events/runtime-client-events'
import { errorMessage } from '#shared/errors/error-message'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '#shared/settings/host-owned-settings'
import type { PausedAccounts } from '#shared/settings/paused-accounts'
import {
  readAccountSoftUsageCap,
  withAccountSoftUsageCap,
  type AccountSoftUsageCap,
  type SoftUsageCaps
} from '#shared/settings/soft-usage-caps'
import { useServerSettingValue } from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type {
  AccountsPanePaused,
  AccountsPaneSectionModel,
  AccountsPaneSoftUsageCaps,
  AccountsPaneSwitchingProviders
} from '../accounts-pane-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '#shared/agent-accounts/automatic-switch-providers'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'

const EMPTY_PAUSED_ACCOUNTS: PausedAccounts = {}
const EMPTY_SOFT_USAGE_CAPS: SoftUsageCaps = {}
const NO_PROVIDER_CHOICES: ProviderChoices = {}

async function persistSoftUsageCap(args: {
  owner: string | null
  provider: AutomaticAccountSwitchProvider
  id: string
  cap: AccountSoftUsageCap | null
  updateFailedMessage: string
  onRemoteSaved: () => void
  onLocalStart: () => () => void
}): Promise<void> {
  const rpcTarget = args.owner
    ? ({ kind: 'environment', environmentId: args.owner } as const)
    : ({ kind: 'local' } as const)
  const params =
    args.cap === null
      ? { provider: args.provider, accountId: args.id, clear: true as const }
      : {
          provider: args.provider,
          accountId: args.id,
          sessionPercent: args.cap.sessionPercent ?? null,
          weeklyPercent: args.cap.weeklyPercent ?? null
        }
  if (args.owner) {
    try {
      await callRuntimeRpc(rpcTarget, 'accounts.setSoftUsageCap', params)
      args.onRemoteSaved()
    } catch (error) {
      toast.error(args.updateFailedMessage, { description: errorMessage(error) })
      throw error
    }
    return
  }
  const clearPending = args.onLocalStart()
  try {
    await callRuntimeRpc(rpcTarget, 'accounts.setSoftUsageCap', params)
  } catch (error) {
    toast.error(args.updateFailedMessage, { description: errorMessage(error) })
    throw error
  } finally {
    clearPending()
  }
}

type ProviderChoices = NonNullable<GlobalSettings['automaticAccountSwitchingByProvider']>

type HostAutomaticSwitchState = {
  enabled: boolean
  pausedAccounts?: PausedAccounts
  softUsageCaps?: SoftUsageCaps
  byProvider?: ProviderChoices
}

const readSetting = (settings: HostSettingsReply): HostAutomaticSwitchState | undefined => {
  const enabled = readHostOwnedSetting(settings, 'automaticAccountSwitching')
  if (enabled === undefined) {
    return undefined
  }
  return {
    enabled,
    pausedAccounts: hostAcceptsSettingWrite(settings, 'pausedAccounts')
      ? readHostOwnedSetting(settings, 'pausedAccounts')
      : undefined,
    softUsageCaps: hostAcceptsSettingWrite(settings, 'softUsageCaps')
      ? readHostOwnedSetting(settings, 'softUsageCaps')
      : undefined,
    byProvider: hostAcceptsSettingWrite(settings, 'automaticAccountSwitchingByProvider')
      ? readHostOwnedSetting(settings, 'automaticAccountSwitchingByProvider')
      : undefined
  }
}

export function useAutomaticAccountSwitching({
  available,
  environmentId,
  settings,
  updateSettingsOrThrow
}: {
  available: boolean
  environmentId: string | null
} & Pick<AccountsPaneSectionModel, 'settings' | 'updateSettingsOrThrow'>): {
  enabled: boolean
  pausedAccounts?: AccountsPanePaused
  softUsageCaps?: AccountsPaneSoftUsageCaps
  /** Present while switching is on for a machine that keeps a choice per provider. */
  providers?: AccountsPaneSwitchingProviders
  save: (on: boolean) => Promise<void>
} | null {
  const t = useTranslate()
  const owner = available ? environmentId : null
  const updateFailedMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
  const { setting, retry, update } = useServerSettingValue({
    environmentId: owner,
    read: readSetting,
    updateFailedMessage
  })
  useEffect(
    () =>
      owner ? onAutomaticAccountSwitchChanged(retry, toRuntimeExecutionHostId(owner)) : undefined,
    [owner, retry]
  )
  const [localPendingPaused, setLocalPendingPaused] = useState<PausedAccounts | null>(null)
  const localGenerationRef = useRef(0)
  const [localPendingCaps, setLocalPendingCaps] = useState<SoftUsageCaps | null>(null)
  const localCapsGenerationRef = useRef(0)

  const pausedValue = owner
    ? setting.state === 'ready'
      ? setting.value.pausedAccounts
      : undefined
    : (localPendingPaused ?? settings.pausedAccounts ?? EMPTY_PAUSED_ACCOUNTS)
  const softCapsValue = owner
    ? setting.state === 'ready'
      ? setting.value.softUsageCaps
      : undefined
    : (localPendingCaps ?? settings.softUsageCaps ?? EMPTY_SOFT_USAGE_CAPS)
  // Every row and its handle ask, so each answer must not scan the list.
  const pausedLookup = useMemo(
    () => (pausedValue ? indexPausedAccounts(pausedValue) : undefined),
    [pausedValue]
  )

  if (!available || (owner && setting.state !== 'ready')) {
    return null
  }
  const enabled = owner
    ? setting.state === 'ready' && setting.value.enabled
    : settings.automaticAccountSwitching === true
  // Undefined for a machine whose Orca is too old to keep a choice per provider.
  const byProvider = owner
    ? setting.state === 'ready'
      ? setting.value.byProvider
      : undefined
    : (settings.automaticAccountSwitchingByProvider ?? NO_PROVIDER_CHOICES)

  const pausedAccounts: AccountsPanePaused | undefined =
    enabled && pausedValue !== undefined
      ? {
          isPaused: (provider, id) => pausedLookup?.[provider]?.has(id) === true,
          toggle: (provider: AutomaticAccountSwitchProvider, id: string) => {
            const current = pausedValue[provider] ?? []
            const nextIds = current.includes(id)
              ? current.filter((entry) => entry !== id)
              : [...current, id]
            const nextMap: PausedAccounts = { ...pausedValue, [provider]: nextIds }
            const patch = { pausedAccounts: { [provider]: nextIds } }
            if (owner) {
              void update(patch, {
                enabled,
                pausedAccounts: nextMap,
                softUsageCaps: softCapsValue,
                byProvider
              })
              return
            }
            const generation = ++localGenerationRef.current
            setLocalPendingPaused(nextMap)
            void Promise.resolve(updateSettingsOrThrow(patch))
              .catch((error) => {
                toast.error(updateFailedMessage, { description: errorMessage(error) })
              })
              .finally(() => {
                if (generation === localGenerationRef.current) {
                  setLocalPendingPaused(null)
                }
              })
          }
        }
      : undefined

  const softUsageCaps: AccountsPaneSoftUsageCaps | undefined =
    enabled && softCapsValue !== undefined
      ? {
          get: (provider, id) =>
            readAccountSoftUsageCap({ softUsageCaps: softCapsValue }, provider, id),
          set: (
            provider: AutomaticAccountSwitchProvider,
            id: string,
            cap: AccountSoftUsageCap | null
          ) =>
            persistSoftUsageCap({
              owner,
              provider,
              id,
              cap,
              updateFailedMessage,
              onRemoteSaved: retry,
              onLocalStart: () => {
                const nextProviderCaps = withAccountSoftUsageCap(softCapsValue[provider], id, cap)
                const nextMap: SoftUsageCaps = { ...softCapsValue, [provider]: nextProviderCaps }
                const generation = ++localCapsGenerationRef.current
                setLocalPendingCaps(nextMap)
                return () => {
                  if (generation === localCapsGenerationRef.current) {
                    setLocalPendingCaps(null)
                  }
                }
              }
            })
        }
      : undefined

  return {
    enabled,
    pausedAccounts,
    softUsageCaps,
    providers:
      enabled && byProvider
        ? {
            isOff: (provider) => byProvider[provider] === false,
            save: (provider, on) => {
              const patch = { automaticAccountSwitchingByProvider: { [provider]: on } }
              if (owner) {
                const next = { ...byProvider, [provider]: on }
                void update(patch, {
                  enabled,
                  pausedAccounts: pausedValue,
                  softUsageCaps: softCapsValue,
                  byProvider: next
                })
                return
              }
              void Promise.resolve(updateSettingsOrThrow(patch)).catch((error) => {
                toast.error(updateFailedMessage, { description: errorMessage(error) })
              })
            }
          }
        : undefined,
    save: async (on: boolean) => {
      const patch = { automaticAccountSwitching: on }
      try {
        await (owner ? update(patch) : updateSettingsOrThrow(patch))
      } catch {
        toast.error(updateFailedMessage)
      }
    }
  }
}

export function AutomaticAccountSwitchingSetting({
  label,
  switching: { enabled, providers, save: saveSetting },
  rotates
}: {
  label: string
  switching: Pick<
    NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>,
    'enabled' | 'providers' | 'save'
  >
  /** Whether a provider has two or more accounts to switch between here. */
  rotates: (provider: AutomaticAccountSwitchProvider) => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, startTransition] = useTransition()
  const descriptionId = useId()
  const description = t(
    'accounts.directory.auto',
    'Try the next eligible account when a usage limit is reached.'
  )
  const off = providers
    ? AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.filter(
        (provider) => rotates(provider) && providers.isOff(provider)
      ).map(getAgentLabel)
    : []
  const offFor =
    off.length === 0
      ? null
      : off.length === 1
        ? t('accounts.automaticSwitch.offForOne', 'Off for {{value0}}', { value0: off[0] })
        : off.length === 2
          ? t('accounts.automaticSwitch.offForTwo', 'Off for {{value0}} and {{value1}}', {
              value0: off[0],
              value1: off[1]
            })
          : t('accounts.automaticSwitch.offForMany', 'Off for {{value0}} providers', {
              value0: off.length
            })
  const name = (
    <>
      <span className="@max-[440px]/providers:hidden">{label}</span>
      <span className="@min-[440px]/providers:hidden">
        {t('accounts.directory.autoShort', 'Auto-switch')}
      </span>
    </>
  )
  return (
    <div id="accounts-automatic-switch" className="scroll-mt-6">
      <SearchableSetting title={label} forceVisible>
        <SettingsSwitchRow
          className="py-3"
          label={
            <span>
              {name}
              {enabled ? (
                <span id={descriptionId} hidden>
                  {description}
                </span>
              ) : null}
            </span>
          }
          labelAccessory={
            offFor ? (
              <span className="ml-2 text-xs text-muted-foreground">{offFor}</span>
            ) : undefined
          }
          description={enabled ? undefined : description}
          describedBy={enabled ? descriptionId : undefined}
          ariaLabel={label}
          checked={enabled}
          disabled={saving}
          onChange={() => startTransition(() => saveSetting(!enabled))}
        />
      </SearchableSetting>
    </div>
  )
}
