import { useEffect, useState } from 'react'
import type { AgentPermissionSettings } from '../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { useAppStore } from '@/store/index'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import {
  readHostAgentLaunchSettings,
  subscribeHostAgentLaunchSettings,
  type AgentLaunchSettingsOwner
} from './agent-launch-settings-transport'

// One read per host at a time, so every view of that host shows the same answer.
const inflight = new Map<string, Promise<AgentPermissionSettings | null>>()

function readHostAgentPermission(
  key: string,
  owner: AgentLaunchSettingsOwner
): Promise<AgentPermissionSettings | null> {
  let read = inflight.get(key)
  if (!read) {
    read = readHostAgentLaunchSettings(owner)
      .then((value) => {
        const permission = value?.agentPermission
        return permission
          ? {
              agentPermissionDefault: permission.default,
              agentPermissionOverrides: permission.overrides
            }
          : null
      })
      .catch(() => null)
      .finally(() => inflight.delete(key))
    inflight.set(key, read)
  }
  return read
}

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
    let generation = 0
    const refresh = (): void => {
      const current = ++generation
      void readHostAgentPermission(key, owner).then((permission) => {
        if (current === generation) {
          setAnswer({ key, permission })
        }
      })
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
      generation = -1
      unsubscribe()
      disconnect()
      // A later return to this host must not show this answer before it is read again.
      setAnswer(null)
    }
  }, [environmentId, pairingRevision, runtimeId, key])
  return answer?.key === key ? answer.permission : null
}
