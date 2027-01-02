import { AgentLaunchArgumentsChanged } from '@/components/agent/launch-settings/use-agent-launch-field-write'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  launchChoiceConflict,
  type AgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '../../../../../../shared/agent-launch/choices/agent-launch-settings'
import {
  type AgentCatalogSlots,
  type AgentPermissionsRenderer,
  AgentLaunchSettingsCatalog
} from './AgentLaunchSettingsCatalog'
import { AgentLaunchSettingsLoading } from './AgentLaunchSettingsLoading'

import {
  fetchHostAgentLaunchSettings,
  mutateHostAgentLaunchSettings,
  readHostAgentLaunchSettings,
  hostSupportsAutoPermissions,
  hostSupportsLaunchChoices,
  hostSupportsNativeChatPermissions,
  hostSupportsOwnChatPermissions,
  type AgentLaunchSettingsOwner
} from '../../../../runtime/agent-launch-settings/agent-launch-settings-transport'
import { Button } from '../../../ui/button'
import {
  useAgentPermissionOverrideNotice,
  type SelectPermissionOverrides
} from '../permissions/agent-permission-override-notice'
import { useTranslate } from '@/i18n/use-translate'

type ReadState =
  | { kind: 'loading' | 'unsupported' | 'failed' }
  | {
      kind: 'ready'
      settings: AgentLaunchSettings
      autoSupported: boolean
      choicesSupported: boolean
      nativeChatPermissionsSupported: boolean
      chatOwnSupported: boolean
    }

async function readHostChoiceConflict(
  owner: AgentLaunchSettingsOwner,
  mutation: AgentLaunchSettingsMutation,
  signal: AbortSignal
) {
  if (
    signal.aborted ||
    mutation.type !== 'launch-choices' ||
    (mutation.expectedModel === undefined && mutation.expectedUserArgs === undefined)
  ) {
    return null
  }
  // This read completes the user's save, even during a relayed host's background catch-up.
  const settings = await fetchHostAgentLaunchSettings(owner, signal, false).catch(() => null)
  if (signal.aborted || !settings?.agentChoices) {
    return null
  }
  const { defaults, userArgs } = settings.agentChoices
  const conflict = launchChoiceConflict(mutation, defaults, userArgs)
  if (!conflict) {
    return null
  }
  const error =
    conflict === 'arguments'
      ? new AgentLaunchArgumentsChanged(userArgs[mutation.agent] ?? '')
      : new Error('agent_launch_settings_conflict')
  return { settings, conflict, error }
}

export function HostAgentLaunchSettings({
  environmentId,
  pairingRevision,
  hostName,
  renderPermissions,
  catalogSlots
}: AgentLaunchSettingsOwner & {
  hostName: string
  renderPermissions: AgentPermissionsRenderer
  catalogSlots?: AgentCatalogSlots
}): React.JSX.Element {
  const t = useTranslate()
  const owner = useMemo(
    () => ({ environmentId, pairingRevision }),
    [environmentId, pairingRevision]
  )
  const detectionTarget = useMemo(
    () => ({ kind: 'runtime' as const, environmentId }),
    [environmentId]
  )
  const notify = useAgentPermissionOverrideNotice()
  const controllerRef = useRef<AbortController | null>(null)
  const currentRead = useRef<ReadState>({ kind: 'loading' })
  const [read, publishRead] = useState(currentRead.current)
  const setRead = useCallback((next: ReadState): void => {
    currentRead.current = next
    publishRead(next)
  }, [])
  const [saveFailure, setSaveFailure] = useState<'model' | 'arguments' | 'save' | null>(null)
  const mutationTail = useRef<Promise<void> | null>(null)
  const refresh = useCallback(async (): Promise<void> => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setRead({ kind: 'loading' })
    try {
      const [
        settings,
        autoSupported,
        nativeChatPermissionsSupported,
        chatOwnSupported,
        choicesSupported
      ] = await Promise.all([
        readHostAgentLaunchSettings(owner, controller.signal),
        hostSupportsAutoPermissions(owner),
        hostSupportsNativeChatPermissions(owner),
        hostSupportsOwnChatPermissions(owner),
        hostSupportsLaunchChoices(owner)
      ])
      if (!controller.signal.aborted) {
        setRead(
          settings
            ? {
                kind: 'ready',
                settings,
                autoSupported,
                choicesSupported,
                nativeChatPermissionsSupported,
                chatOwnSupported
              }
            : { kind: 'unsupported' }
        )
      }
    } catch {
      if (!controller.signal.aborted) {
        setRead({ kind: 'failed' })
      }
    }
  }, [owner, setRead])
  useEffect(() => {
    void refresh()
    return () => controllerRef.current?.abort()
  }, [refresh])
  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    const write = (mutationTail.current ?? Promise.resolve()).catch(() => {}).then(operation)
    mutationTail.current = write
    return write
  }
  const write = async (
    mutation: AgentLaunchSettingsMutation,
    acknowledged?: (before: AgentLaunchSettings, after: AgentLaunchSettings) => void
  ): Promise<void> => {
    const controller = controllerRef.current
    const latest = currentRead.current
    if (!controller || controller.signal.aborted || latest.kind !== 'ready') {
      throw new Error('agent_launch_settings_unavailable')
    }
    setSaveFailure(null)
    try {
      const settings = await mutateHostAgentLaunchSettings(owner, mutation, controller.signal)
      if (!controller.signal.aborted) {
        setRead({ ...latest, settings })
        acknowledged?.(latest.settings, settings)
      }
    } catch {
      const refreshed = await readHostChoiceConflict(owner, mutation, controller.signal)
      if (!controller.signal.aborted && refreshed) {
        setRead({ ...latest, settings: refreshed.settings })
        setSaveFailure(refreshed.conflict)
        throw refreshed.error
      }
      if (!controller.signal.aborted) {
        setSaveFailure('save')
      }
      throw new Error('agent_launch_settings_save_failed')
    }
  }
  const permissions = () => {
    const latest = currentRead.current
    return latest.kind === 'ready' ? latest.settings.agentPermission : undefined
  }
  const follow = (select: SelectPermissionOverrides) =>
    enqueue(async () => {
      for (const agent of select(permissions())) {
        if (select(permissions()).includes(agent)) {
          await write({ type: 'permission', agent, choice: 'default' })
        }
      }
    })
  const mutate = (mutation: AgentLaunchSettingsMutation): Promise<void> =>
    enqueue(() =>
      write(mutation, (before, after) =>
        notify(before.agentPermission, after.agentPermission, mutation, follow)
      )
    )
  if (read.kind === 'loading') {
    return <AgentLaunchSettingsLoading />
  }
  if (read.kind !== 'ready') {
    return (
      <div
        data-agent-settings-state={read.kind}
        className="space-y-2 text-sm text-muted-foreground"
      >
        <p>
          {read.kind === 'unsupported'
            ? t(
                'settings.agents.updateHost',
                'Update this server to edit its agent launch settings.'
              )
            : t(
                'settings.agents.readFailed',
                'Couldn’t read agent settings. Check the host connection and try again.'
              )}
        </p>
        {read.kind === 'failed' ? (
          <Button type="button" variant="ghost" size="xs" onClick={() => void refresh()}>
            {t('auto.components.settings.AgentsPane.retryDetection', 'Retry')}
          </Button>
        ) : null}
      </div>
    )
  }
  return (
    <div className="space-y-3">
      <fieldset className="min-w-0 space-y-10">
        <AgentLaunchSettingsCatalog
          settings={read.settings}
          mutate={mutate}
          detectionTarget={detectionTarget}
          hostName={hostName}
          renderPermissions={renderPermissions}
          autoSupported={read.autoSupported}
          choicesSupported={read.choicesSupported}
          nativeChatPermissionsSupported={read.nativeChatPermissionsSupported}
          chatOwnSupported={read.chatOwnSupported}
          catalogSlots={catalogSlots}
          refreshSettings={() => void refresh()}
        />
      </fieldset>
      {saveFailure ? (
        <p role="alert" className="text-xs text-destructive">
          {saveFailure === 'arguments'
            ? t(
                'settings.agents.argumentsChanged',
                'Launch arguments changed. Review your draft before saving again.'
              )
            : saveFailure === 'model'
              ? t(
                  'settings.agents.modelChanged',
                  'The model changed. Choose the reasoning effort again.'
                )
              : t(
                  'settings.agents.saveFailed',
                  'Couldn’t save agent settings. Check the host connection and try again.'
                )}
        </p>
      ) : null}
    </div>
  )
}
