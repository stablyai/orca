import { useEffect, useState } from 'react'
import type { Project } from '#shared/project/project-types'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import type { InfisicalHostAuthSelection } from '#shared/project/secrets/project-secret-types'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { sameInfisicalConnector } from '#shared/project/secrets/infisical-connector-config'
import { toast } from 'sonner'
import {
  getProjectInfisicalAuth,
  infisicalAuthPairingRevision,
  InfisicalAuthHostUnsupportedError,
  setProjectInfisicalAuth,
  syncInfisicalConnectorOnHost
} from '@/lib/project-secrets/project-secret-host-client'
import { prepareInfisicalConnectorMirror } from '@/lib/project-secrets/infisical-connector-mirror'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { projectConfigSiblingHostIds } from '@/store/projects/project-config-siblings'
import { ProjectInfisicalProviderDialog } from './ProjectInfisicalProviderDialog'
import { useProjectSecretHosts } from './use-project-secrets-state'

function prepareMirroring({
  projectId,
  selectedHost,
  selected,
  desired,
  hosts,
  t
}: {
  projectId: string
  selectedHost: ExecutionHostId
  selected: Awaited<ReturnType<typeof getProjectInfisicalAuth>>
  desired: ProjectInfisicalConnector | null
  hosts: ReturnType<typeof useProjectSecretHosts>
  t: ReturnType<typeof useTranslate>
}) {
  const { projectHostSetups } = useAppStore.getState()
  const peers = projectConfigSiblingHostIds(projectHostSetups, projectId, selectedHost)
  if (selectedHost !== LOCAL_EXECUTION_HOST_ID) {
    peers.add(LOCAL_EXECUTION_HOST_ID)
  }
  if (peers.size === 0) {
    return
  }
  const publish = prepareInfisicalConnectorMirror([...peers], selected.connector, desired, {
    read: async (peerId) => {
      const pairingRevision = infisicalAuthPairingRevision(peerId)
      const peer = await syncInfisicalConnectorOnHost({ projectId }, peerId, pairingRevision)
      return peer && { ...peer, pairingRevision }
    },
    replace: async (peerId, peer) => {
      const result = await syncInfisicalConnectorOnHost(
        {
          projectId,
          change: { expectedConnectorStamp: peer.connectorStamp, connector: desired }
        },
        peerId,
        peer.pairingRevision
      )
      if (!result) {
        throw new Error('infisical_peer_unavailable')
      }
    }
  })
  return async () => {
    const failed = await publish(async () => {
      const current = await syncInfisicalConnectorOnHost(
        { projectId },
        selectedHost,
        selected.pairingRevision
      )
      return current !== null && sameInfisicalConnector(current.connector, desired)
    })
    if (failed.length > 0) {
      const labels = failed.map(
        (id) =>
          hosts.find((host) => host.id === id)?.label ??
          t('settings.project.secrets.localHost', 'This device')
      )
      toast.warning(
        t(
          'auto.store.projects.syncPartialWarning',
          'Updated project settings, but could not sync to: {{hosts}}',
          { hosts: labels.join(', ') }
        )
      )
    }
  }
}

function assertInfisicalPairing(hostId: ExecutionHostId, pairingRevision: number | undefined) {
  if (infisicalAuthPairingRevision(hostId) !== pairingRevision) {
    throw new Error('infisical_connector_conflict')
  }
}

export function ProjectInfisicalHostSettings({
  project,
  onClose
}: {
  project: Project
  onClose: () => void
}) {
  const t = useTranslate()
  const hosts = useProjectSecretHosts(project.id)
  const [hostOverride, setHostOverride] = useState<ExecutionHostId>()
  const hostId = (hosts.find((host) => host.id === hostOverride) ?? hosts[0])?.id
  const [loaded, setLoaded] = useState<{
    hostId: ExecutionHostId
    snapshot?: Awaited<ReturnType<typeof getProjectInfisicalAuth>>
    error?: 'unsupported' | 'unavailable'
  }>()
  const [reload, setReload] = useState(0)
  const [saveError, setSaveError] = useState<string>()
  const result = loaded?.hostId === hostId ? loaded : undefined
  const projectId = project.id
  useEffect(() => {
    if (!hostId) {
      return
    }
    let active = true
    void getProjectInfisicalAuth(projectId, hostId).then(
      (snapshot) => {
        if (active) {
          setLoaded({ hostId, snapshot })
        }
      },
      (error: unknown) => {
        if (active) {
          setLoaded({
            hostId,
            error:
              error instanceof InfisicalAuthHostUnsupportedError ? 'unsupported' : 'unavailable'
          })
        }
      }
    )
    return () => {
      active = false
    }
  }, [projectId, hostId, reload])
  const snapshot = result?.snapshot
  async function save(
    connector: ProjectInfisicalConnector | undefined,
    selection: InfisicalHostAuthSelection | null
  ) {
    if (!hostId || !snapshot) {
      throw new Error('Infisical host settings are unavailable')
    }
    const selectedHost = hostId
    const selected = snapshot
    setSaveError(undefined)
    const desired = connector ?? null
    const changed = !sameInfisicalConnector(snapshot.connector, desired)
    let mirror: (() => Promise<void>) | undefined
    try {
      assertInfisicalPairing(hostId, snapshot.pairingRevision)
      if (changed) {
        mirror = prepareMirroring({ projectId, selectedHost, selected, desired, hosts, t })
      }
      const target = {
        projectId: project.id,
        expectedConnectorStamp: snapshot.connectorStamp,
        ...(changed ? { updateConnector: true as const } : {})
      }
      await setProjectInfisicalAuth(
        connector && selection
          ? {
              ...target,
              infisicalProjectId: connector.infisicalProjectId,
              environment: connector.environment,
              path: connector.path,
              selection
            }
          : { ...target, selection: null },
        hostId,
        snapshot.pairingRevision
      )
      await mirror?.()
      onClose()
    } catch (error) {
      const partialSave = hasRuntimeRpcErrorCode(
        error,
        'infisical_connector_saved_auth_write_failed'
      )
      const partialDisconnect = hasRuntimeRpcErrorCode(
        error,
        'infisical_disconnected_auth_write_failed'
      )
      const conflict =
        hasRuntimeRpcErrorCode(error, 'infisical_connector_conflict') ||
        hasRuntimeRpcErrorCode(error, 'runtime_environment_changed')
      if (!partialSave && !partialDisconnect && !conflict) {
        throw error
      }
      if (partialSave || partialDisconnect) {
        await mirror?.()
      }
      setSaveError(
        partialSave
          ? t(
              'settings.project.infisical.partialSave',
              'The connector was saved, but authentication could not be saved on this host. Confirm it again.'
            )
          : partialDisconnect
            ? t(
                'settings.project.infisical.partialDisconnect',
                'The connector was disconnected, but its saved authentication could not be cleared on this host.'
              )
            : t(
                'settings.project.infisical.savedConflict',
                'The connector or host pairing changed. Review the current settings before saving again.'
              )
      )
      setLoaded(undefined)
      setReload((value) => value + 1)
    }
  }
  const hostError =
    result?.error === 'unsupported'
      ? t(
          'settings.project.infisical.authHostUnsupported',
          'Update Orca on this host to change Infisical authentication.'
        )
      : result?.error
        ? t(
            'settings.project.infisical.authHostUnavailable',
            'Could not load Infisical authentication on this host.'
          )
        : undefined
  return (
    <ProjectInfisicalProviderDialog
      key={`${hostId}:${reload}:${snapshot?.state.status ?? result?.error ?? 'loading'}`}
      initialConfig={snapshot?.connector ?? undefined}
      initialAuth={snapshot?.state}
      hostError={hostError}
      saveError={saveError}
      hosts={hosts}
      hostId={hostId}
      onHostChange={(id) => {
        const host = hosts.find((item) => item.id === id)
        if (host) {
          setSaveError(undefined)
          setHostOverride(host.id)
        }
      }}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      onSave={save}
      onDisconnect={() => save(undefined, null)}
    />
  )
}
