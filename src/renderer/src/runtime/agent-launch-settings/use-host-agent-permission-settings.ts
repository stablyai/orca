import { useEffect, useState } from 'react'
import type { AgentPermissionSettings } from '../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { useAppStore } from '@/store/index'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import {
  readHostAgentLaunchSettings,
  subscribeHostAgentLaunchSettings
} from './agent-launch-settings-transport'

/** A paired host's own Agent Permissions, re-read when they change or contact returns; null until
 *  it answers, when it can't, or with no host. */
export function useHostAgentPermissionSettings(
  environmentId: string | null
): AgentPermissionSettings | null {
  const environment = useAppStore((state) =>
    environmentId
      ? state.runtimeEnvironments.find((entry) => entry.id === environmentId)
      : undefined
  )
  const pairingRevision = environment?.pairingRevision ?? environment?.createdAt
  const runtimeId = environment?.runtimeId ?? undefined
  const key = JSON.stringify([environmentId, pairingRevision, runtimeId])
  const [answer, setAnswer] = useState<{
    key: string
    permission: AgentPermissionSettings | null
  } | null>(null)
  useEffect(() => {
    if (!environmentId) {
      return
    }
    const owner = { environmentId, pairingRevision, runtimeId }
    let controller = new AbortController()
    const refresh = (): void => {
      controller.abort()
      const readController = new AbortController()
      controller = readController
      void readHostAgentLaunchSettings(owner, readController.signal).then(
        (value) => {
          if (!readController.signal.aborted) {
            const permission = value?.agentPermission
            setAnswer({
              key,
              permission: permission
                ? {
                    agentPermissionDefault: permission.default,
                    agentPermissionOverrides: permission.overrides
                  }
                : null
            })
          }
        },
        () => {
          if (!readController.signal.aborted) {
            setAnswer({ key, permission: null })
          }
        }
      )
    }
    const unsubscribe = subscribeHostAgentLaunchSettings((changedOwner) => {
      if (
        changedOwner.environmentId === environmentId &&
        changedOwner.pairingRevision === pairingRevision
      ) {
        refresh()
      }
    })
    const disconnect = subscribeRuntimeHostContactRegained(environmentId, refresh)
    refresh()
    return () => {
      controller.abort()
      unsubscribe()
      disconnect()
    }
  }, [environmentId, pairingRevision, runtimeId, key])
  return answer?.key === key ? answer.permission : null
}
