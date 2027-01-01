import { AgentLaunchArgumentsChanged } from '@/components/agent/launch-settings/use-agent-launch-field-write'
import { normalizeTuiAgentArgsRecord } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useChatSettingsOwnPermissions } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { toast } from 'sonner'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { wholeAgentEnvironmentUpdates } from '../../../../../../shared/agent-launch/choices/agent-launch-permission-updates'
import { useRef } from 'react'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import {
  agentLaunchSettingsMutationUpdates,
  launchChoiceConflict,
  projectAgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '../../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  AgentLaunchSettingsCatalog,
  type AgentCatalogSlots,
  type AgentPermissionsRenderer
} from './AgentLaunchSettingsCatalog'
import { AgentLaunchSettingsLoading } from './AgentLaunchSettingsLoading'
import { HostAgentLaunchSettings } from './HostAgentLaunchSettings'
import { SettingsHostScopeUnavailableNotice } from '../../host-scope/SettingsHostScopePicker'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useSavedHostName } from '@/runtime/hosts/display/saved-host-name'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  useAgentPermissionOverrideNotice,
  type SelectPermissionOverrides
} from '../permissions/agent-permission-override-notice'

export function AgentLaunchSettingsSection({
  settings,
  updateSettings,
  hostScope,
  renderPermissions,
  catalogSlots
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  /** Host chosen in the Settings host menu; launch settings are edited in that host's store. */
  hostScope: SettingsHostScope
  renderPermissions: AgentPermissionsRenderer
  catalogSlots?: AgentCatalogSlots
}): React.JSX.Element {
  const environmentId = runtimeTargetEnvironmentId(hostScope.target)
  const environment = useAppStateValue((state) =>
    environmentId ? state.runtimeEnvironments.find((entry) => entry.id === environmentId) : null
  )
  const hostName = useSavedHostName(environmentId)
  return (
    <section className="space-y-10">
      {!environmentId ? (
        <LocalAgentLaunchSettings
          settings={settings}
          updateSettings={updateSettings}
          renderPermissions={renderPermissions}
          catalogSlots={catalogSlots}
        />
      ) : environment ? (
        <HostAgentLaunchSettings
          key={`${environmentId}:${environment.pairingRevision ?? environment.createdAt}`}
          environmentId={environmentId}
          pairingRevision={environment.pairingRevision ?? environment.createdAt}
          hostName={hostName ?? environment.name}
          renderPermissions={renderPermissions}
          catalogSlots={catalogSlots}
        />
      ) : !hostScope.available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : (
        <AgentLaunchSettingsLoading />
      )}
    </section>
  )
}

function LocalAgentLaunchSettings({
  settings,
  updateSettings,
  renderPermissions,
  catalogSlots
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  renderPermissions: AgentPermissionsRenderer
  catalogSlots?: AgentCatalogSlots
}): React.JSX.Element {
  const t = useTranslate()
  const notify = useAgentPermissionOverrideNotice()
  const chatOwnSupported = useChatSettingsOwnPermissions()
  const tail = useRef<Promise<void> | null>(null)
  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    const write = (tail.current ?? Promise.resolve()).catch(() => {}).then(operation)
    tail.current = write
    return write
  }
  const current = () => useAppStore.getState().settings ?? settings
  const permissions = (latest = current()) => {
    return latest.agentPermissionDefault
      ? { default: latest.agentPermissionDefault, overrides: latest.agentPermissionOverrides ?? {} }
      : undefined
  }
  const failed = (agent: TuiAgent | undefined) => (error: unknown) => {
    toast.error(
      agent
        ? t(
            'settings.agents.localSaveFailedAgent',
            '{{agent}} settings could not be saved. Try again.',
            { agent: getAgentLabel(agent) }
          )
        : t('settings.agents.localSaveFailed', 'Agent settings could not be saved. Try again.')
    )
    throw error
  }
  const write = (
    agent: TuiAgent | undefined,
    compute: (current: GlobalSettings, platform: NodeJS.Platform) => Partial<GlobalSettings>
  ): Promise<GlobalSettings> => {
    return Promise.resolve()
      .then(async () => {
        const latest = current()
        const updates = compute(latest, window.api.platform.get().platform)
        let acknowledged = latest
        if (Object.keys(updates).length) {
          await useAppStore.getState().updateSettingsOrThrow(updates, (settings) => {
            acknowledged = settings
          })
        }
        return acknowledged
      })
      .catch(failed(agent))
  }
  const apply = (agent: TuiAgent | undefined, compute: Parameters<typeof write>[1]) =>
    enqueue(async () => {
      await write(agent, compute)
    })
  const follow = (select: SelectPermissionOverrides) =>
    enqueue(async () => {
      let agent: TuiAgent | undefined
      let attempted = false
      try {
        for (agent of select(permissions(await window.api.settings.get()))) {
          if (select(permissions(await window.api.settings.get())).includes(agent)) {
            attempted = true
            await callRuntimeRpc(LOCAL_DETECTION_TARGET, 'settings.mutateAgentLaunch', {
              type: 'permission',
              agent,
              choice: 'default'
            })
          }
        }
      } catch (error) {
        failed(agent)(error)
      } finally {
        if (attempted) {
          await useAppStore.getState().fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
        }
      }
    })
  const mutate = (mutation: AgentLaunchSettingsMutation): Promise<void> =>
    enqueue(async () => {
      if (mutation.type === 'launch-choices') {
        const previous = current()
        const refresh = (onLocalSettingsRead?: (settings: GlobalSettings) => void) =>
          appStoreActions.fetchSettings({
            deferOwnerWorktreeVisibilityDefaults: true,
            onLocalSettingsRead
          })
        try {
          await callRuntimeRpc(LOCAL_DETECTION_TARGET, 'settings.mutateAgentLaunch', mutation)
        } catch (error) {
          if (mutation.expectedModel !== undefined || mutation.expectedUserArgs !== undefined) {
            let read: GlobalSettings | undefined
            await refresh((fresh) => {
              read = fresh
            }).catch(failed(mutation.agent))
            // A competing refresh can publish first. A failed read alone cannot confirm a conflict.
            const latest = read ?? current()
            const { agent } = mutation
            const conflict = launchChoiceConflict(
              mutation,
              latest.agentLaunchChoices,
              latest.agentDefaultArgs
            )
            const changed =
              conflict === 'arguments'
                ? previous.agentDefaultArgs?.[agent] !== latest.agentDefaultArgs?.[agent]
                : previous.agentLaunchChoices?.[agent]?.model !==
                  latest.agentLaunchChoices?.[agent]?.model
            if (conflict && (read || changed)) {
              toast.error(
                conflict === 'arguments'
                  ? t(
                      'settings.agents.argumentsChanged',
                      'Launch arguments changed. Review your draft before saving again.'
                    )
                  : t(
                      'settings.agents.modelChanged',
                      'The model changed. Choose the reasoning effort again.'
                    )
              )
              if (conflict === 'arguments') {
                throw new AgentLaunchArgumentsChanged(
                  normalizeTuiAgentArgsRecord(latest.agentDefaultArgs)[agent] ?? ''
                )
              }
              throw error
            }
          }
          failed(mutation.agent)(error)
        }
        await refresh().catch(failed(mutation.agent))
        return
      }
      const before = permissions()
      const after = await write(
        mutation.type !== 'default' && 'agent' in mutation ? mutation.agent : undefined,
        (latest, platform) => agentLaunchSettingsMutationUpdates(latest, mutation, platform)
      )
      notify(before, permissions(after), mutation, follow)
    })
  const saveEnvironment = (agent: TuiAgent, requested: Record<string, string>): Promise<void> =>
    apply(agent, (current, platform) =>
      wholeAgentEnvironmentUpdates(current, agent, requested, platform)
    )

  return (
    <AgentLaunchSettingsCatalog
      settings={projectAgentLaunchSettings(settings, window.api.platform.get().platform)}
      mutate={mutate}
      detectionTarget={LOCAL_DETECTION_TARGET}
      hostName={null}
      renderPermissions={renderPermissions}
      nativeChatPermissionsSupported
      chatOwnSupported={chatOwnSupported}
      catalogSlots={catalogSlots}
      local={{ settings, updateSettings, saveEnvironment }}
    />
  )
}

const LOCAL_DETECTION_TARGET = { kind: 'local' } as const
