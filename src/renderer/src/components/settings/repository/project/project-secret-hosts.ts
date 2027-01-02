import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { pairingEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import type { Project } from '#shared/project/project-types'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { Translate } from '@/i18n/use-translate'
import { isRuntimeHostKnownUnreachable } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { listedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'

export type ProjectSecretComputer = { id: ExecutionHostId; label: string }

/** The computers `updateProject` writes config to, the picked one included; SSH machines keep no secrets. */
export function selectProjectSecretHostIds(
  state: Pick<AppState, 'repos' | 'projects' | 'projectHostSetups'>,
  projectId: string | undefined,
  pickedHostId: ExecutionHostId
): ExecutionHostId[] {
  const { setups } = getProjectHostSetupProjectionFromState(state)
  const picked = setups.filter((setup) => setup.hostId === pickedHostId)
  const ids = [...state.projectHostSetups, ...picked]
    .filter((setup) => setup.projectId === projectId)
    .map((setup) => setup.hostId)
    .filter((id) => parseExecutionHostId(id)?.kind !== 'ssh')
  return ids.length > 0 ? [...new Set(ids)] : [LOCAL_EXECUTION_HOST_ID]
}

/** Other computers are named as the picker names them; a shared one also gets its own, unique name. */
export function nameProjectSecretComputers(
  ids: readonly ExecutionHostId[],
  t: Translate
): ProjectSecretComputer[] {
  const state = useAppStore.getState()
  const label = (id: ExecutionHostId, settings = state.settings): string =>
    id === LOCAL_EXECUTION_HOST_ID
      ? t('settings.project.secrets.localHost', 'This device')
      : selectExecutionHostDisplayLabel({ ...state, settings }, id, { t })
  const shown = ids.map((id) => label(id))
  return ids.map((id, index) => {
    const own = label(id, null)
    const name = shown[index] ?? own
    const isShared = shown.indexOf(name) !== shown.lastIndexOf(name)
    return { id, label: isShared && name !== own ? `${name} (${own})` : name }
  })
}

/** What removing `name` is about right now; `key` stays the same through events that don't matter to it. */
export function readProjectSecretRemoval(
  shown: Project,
  yamlHooks: OrcaHooks | null,
  pickedHostId: ExecutionHostId,
  name: string
) {
  const state = useAppStore.getState()
  const project = state.projects.find((entry) => entry.id === shown.id) ?? shown
  const hostIds = selectProjectSecretHostIds(state, project.id, pickedHostId)
  const declared = project.config?.secretDeclarations?.find((entry) => entry.name === name)
  const revision = (id: string): number | undefined =>
    listedRuntimeEnvironmentRevision(runtimeEnvironmentById(state.runtimeEnvironments, id), id)
  const pairings = hostIds.toSorted().map((id) => {
    const host = parseExecutionHostId(id)
    const environmentId = host?.kind === 'runtime' ? host.environmentId : ''
    return [id, revision(environmentId), revision(pairingEnvironmentId(environmentId))]
  })
  const inYaml = yamlHooks?.secrets?.some((entry) => entry.name === name) ?? false
  const key = JSON.stringify([
    [project.id, project.createdAt, inYaml],
    declared && [declared.required, declared.description, declared.stage],
    pairings
  ])
  return { project, hostIds, key }
}

export function isProjectSecretHostOffline(hostId: ExecutionHostId): boolean {
  const host = parseExecutionHostId(hostId)
  return (
    host?.kind === 'runtime' &&
    isRuntimeHostKnownUnreachable(readRuntimeHostStatusEntry(host.environmentId)?.snapshot)
  )
}
