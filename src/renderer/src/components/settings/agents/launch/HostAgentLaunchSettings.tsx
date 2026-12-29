import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsMutation
} from '../../../../../../shared/agent-launch/choices/agent-launch-settings'
import {
  type AgentPermissionsRenderer,
  AgentLaunchSettingsCatalog
} from './AgentLaunchSettingsCatalog'
import { AgentLaunchSettingsLoading } from './AgentLaunchSettingsLoading'

import {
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
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'

const pendingWrites = new Map<string, Promise<void>>()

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

export function HostAgentLaunchSettings({
  environmentId,
  pairingRevision,
  hostName,
  renderPermissions
}: AgentLaunchSettingsOwner & {
  hostName: string
  renderPermissions: AgentPermissionsRenderer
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
  const [saveFailed, setSaveFailed] = useState(false)
  const saveFailedText = t(
    'settings.agents.saveFailed',
    'Couldn’t save agent settings. Check the host connection and try again.'
  )
  const mounted = useMountedRef()
  // Outlives this page, so edits made just before leaving are still saved, in order.
  const writesKey = JSON.stringify([environmentId, pairingRevision])
  const refresh = useCallback(async (): Promise<void> => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setRead({ kind: 'loading' })
    try {
      await pendingWrites.get(writesKey)?.catch(() => {})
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
  }, [owner, setRead, writesKey])
  useEffect(() => {
    void refresh()
    return () => controllerRef.current?.abort()
  }, [refresh])
  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    const write = (pendingWrites.get(writesKey) ?? Promise.resolve())
      .catch(() => {})
      .then(operation)
    pendingWrites.set(writesKey, write)
    const clear = (): void => {
      if (pendingWrites.get(writesKey) === write) {
        pendingWrites.delete(writesKey)
      }
    }
    write.then(clear, clear)
    return write
  }
  const attempt = async (
    operation: () => Promise<AgentLaunchSettings | null>
  ): Promise<{ before: AgentLaunchSettings; after: AgentLaunchSettings } | null> => {
    setSaveFailed(false)
    try {
      const settings = await operation()
      const latest = currentRead.current
      if (!settings || latest.kind !== 'ready') {
        return null
      }
      setRead({ ...latest, settings })
      return { before: latest.settings, after: settings }
    } catch {
      if (mounted.current) {
        setSaveFailed(true)
      } else {
        toast.error(saveFailedText, { id: writesKey })
      }
      throw new Error('agent_launch_settings_save_failed')
    }
  }
  const follow = (select: SelectPermissionOverrides) =>
    enqueue(async () => {
      const latest = currentRead.current
      const shown = latest.kind === 'ready' ? latest.settings.agentPermission : undefined
      for (const agent of select(shown)) {
        // Another client may have changed the permission this toast offered to replace.
        const fresh = await attempt(() => readHostAgentLaunchSettings(owner))
        if (select(fresh?.after.agentPermission).includes(agent)) {
          await attempt(() =>
            mutateHostAgentLaunchSettings(owner, { type: 'permission', agent, choice: 'default' })
          )
        }
      }
    })
  const mutate = (mutation: AgentLaunchSettingsMutation): Promise<void> =>
    enqueue(async () => {
      const saved = await attempt(() => mutateHostAgentLaunchSettings(owner, mutation))
      if (saved) {
        notify(saved.before.agentPermission, saved.after.agentPermission, mutation, follow)
      }
    })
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
          refreshSettings={() => void refresh()}
        />
      </fieldset>
      {saveFailed ? (
        <p role="alert" className="text-xs text-destructive">
          {saveFailedText}
        </p>
      ) : null}
    </div>
  )
}
