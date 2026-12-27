import { appStoreActions } from '@/store/actions'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useChatSettingsOwnPermissions } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { toast } from 'sonner'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { agentEnvironmentPatch } from '#shared/agent-launch/choices/agent-launch-environment-updates'
import { useRef } from 'react'
import { useAppStore } from '@/store/index'
import {
  projectAgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '#shared/agent-launch/choices/agent-launch-settings'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  AgentLaunchSettingsCatalog,
  type AgentPermissionsRenderer
} from './AgentLaunchSettingsCatalog'
import { AgentLaunchSettingsLoading } from './AgentLaunchSettingsLoading'
import { HostAgentLaunchSettings } from './HostAgentLaunchSettings'
import { SettingsHostScopeUnavailableNotice } from '../../host-scope/SettingsHostScopePicker'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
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
  renderPermissions
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  /** Host chosen in the Settings host menu; launch settings are edited in that host's store. */
  hostScope: SettingsHostScope
  renderPermissions: AgentPermissionsRenderer
}): React.JSX.Element {
  const environmentId = runtimeTargetEnvironmentId(hostScope.target)
  const environment = useAppStateValue((state) =>
    environmentId ? state.runtimeEnvironments.find((entry) => entry.id === environmentId) : null
  )
  return (
    <section className="space-y-10">
      {!environmentId ? (
        <LocalAgentLaunchSettings
          settings={settings}
          updateSettings={updateSettings}
          renderPermissions={renderPermissions}
        />
      ) : environment ? (
        <HostAgentLaunchSettings
          key={`${environmentId}:${environment.pairingRevision ?? environment.createdAt}`}
          environmentId={environmentId}
          pairingRevision={environment.pairingRevision ?? environment.createdAt}
          hostName={environment.name}
          renderPermissions={renderPermissions}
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
  renderPermissions
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  renderPermissions: AgentPermissionsRenderer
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
          await appStoreActions.fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
        }
      }
    })
  const mutate = (mutation: AgentLaunchSettingsMutation): Promise<void> =>
    enqueue(async () => {
      const before = permissions()
      try {
        await callRuntimeRpc(LOCAL_DETECTION_TARGET, 'settings.mutateAgentLaunch', mutation)
        await appStoreActions.fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
        notify(before, permissions(), mutation, follow)
      } catch (error) {
        failed(mutation.type !== 'default' && 'agent' in mutation ? mutation.agent : undefined)(
          error
        )
      }
    })
  const saveEnvironment = (
    agent: TuiAgent,
    requested: Record<string, string>,
    origin: Record<string, string>
  ): Promise<void> =>
    mutate(agentEnvironmentPatch(agent, origin, requested, window.api.platform.get().platform))

  return (
    <AgentLaunchSettingsCatalog
      settings={projectAgentLaunchSettings(settings, window.api.platform.get().platform)}
      mutate={mutate}
      detectionTarget={LOCAL_DETECTION_TARGET}
      hostName={null}
      renderPermissions={renderPermissions}
      nativeChatPermissionsSupported
      chatOwnSupported={chatOwnSupported}
      local={{ settings, updateSettings, saveEnvironment }}
    />
  )
}

const LOCAL_DETECTION_TARGET = { kind: 'local' } as const
