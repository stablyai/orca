import { useEffect, useSyncExternalStore } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  getRuntimeTargetIdentity,
  selectRemoteHostSkillStateKey
} from './installed-agent-skill-matching'
import {
  INSTALLED_AGENT_SKILLS_CHANGED_EVENT,
  INSTALLED_AGENT_SKILLS_REFRESHED_EVENT
} from './installed-agent-skills-change-event'

/** Tracks pairing revision and disconnect/reconnect epochs for a remote skill discovery target. */
export function useRemoteSkillDiscoveryIdentity(runtimeTarget: RuntimeClientTarget | null): {
  runtimeTargetIdentity: string
  runtimeRevisionKey: string | undefined
  remoteHostStateKey: string
  remoteHostDisconnected: boolean
} {
  const environmentId = runtimeTarget?.kind === 'environment' ? runtimeTarget.environmentId : null
  const pairingRevision = useSyncExternalStore(
    onRuntimeEnvironmentRevisionsPublished,
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined),
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined)
  )
  const remoteHostStateKey = useRuntimeHostStatusSelector(
    environmentId,
    selectRemoteHostSkillStateKey
  )
  const epoch = remoteHostStateKey.includes(':')
    ? remoteHostStateKey.slice(remoteHostStateKey.indexOf(':') + 1)
    : ''
  const runtimeRevisionKey =
    environmentId !== null ? `${pairingRevision ?? ''}/${epoch}` : undefined
  return {
    runtimeTargetIdentity: getRuntimeTargetIdentity(runtimeTarget, pairingRevision),
    runtimeRevisionKey,
    remoteHostStateKey,
    remoteHostDisconnected: environmentId !== null && remoteHostStateKey.startsWith('disconnected:')
  }
}

export function useInstalledAgentSkillRefreshListeners(
  enabled: boolean,
  refresh: (force?: boolean, showLoading?: boolean) => Promise<boolean>
): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    const refreshFromInstall = (): void => {
      void refresh(true)
    }
    const refreshQuietly = (): void => {
      void refresh(false, false)
    }
    window.addEventListener('focus', refreshQuietly)
    window.addEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, refreshFromInstall)
    window.addEventListener(INSTALLED_AGENT_SKILLS_REFRESHED_EVENT, refreshQuietly)
    return () => {
      window.removeEventListener('focus', refreshQuietly)
      window.removeEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, refreshFromInstall)
      window.removeEventListener(INSTALLED_AGENT_SKILLS_REFRESHED_EVENT, refreshQuietly)
    }
  }, [enabled, refresh])
}
