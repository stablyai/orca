import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WakaTimeActivityEvent,
  WakaTimeOpenProject
} from '../../../../shared/wakatime/wakatime-types'

export type RoutedWakaTimeOpenProject = WakaTimeOpenProject & {
  environmentId?: string
}

export type RoutedWakaTimeActivity = {
  target: RuntimeClientTarget
  event: WakaTimeActivityEvent
}

export type PartitionedWakaTimeOpenProjects = {
  localProjects: WakaTimeOpenProject[]
  remoteProjectsByEnvironmentId: Map<string, WakaTimeOpenProject[]>
}

/**
 * Routes an activity event to exactly one host (never both) to prevent duplicate heartbeats.
 * When a remote host owns WakaTime, the event is sent there with `isRemote: false` because
 * the workspace paths are local to that remote host. Otherwise local WakaTime tracks it as fallback.
 */
export function resolveWakaTimeActivityRoute(
  event: WakaTimeActivityEvent,
  environmentId: string | undefined,
  doesRemoteHostOwn: (envId: string) => boolean
): RoutedWakaTimeActivity {
  if (environmentId && doesRemoteHostOwn(environmentId)) {
    return {
      target: { kind: 'environment', environmentId },
      event: { ...event, isRemote: false }
    }
  }
  return {
    target: { kind: 'local' },
    event: {
      ...event,
      isRemote: Boolean(event.isRemote || environmentId)
    }
  }
}

/**
 * Partitions open projects so each project is owned by either its configured remote host
 * or local WakaTime (fallback), preventing relay-mode duplication across hosts.
 */
export function partitionWakaTimeOpenProjects(
  projects: readonly RoutedWakaTimeOpenProject[],
  doesRemoteHostOwn: (envId: string) => boolean
): PartitionedWakaTimeOpenProjects {
  const localProjects: WakaTimeOpenProject[] = []
  const remoteProjectsByEnvironmentId = new Map<string, WakaTimeOpenProject[]>()

  for (const { environmentId, ...project } of projects) {
    if (environmentId && doesRemoteHostOwn(environmentId)) {
      const list = remoteProjectsByEnvironmentId.get(environmentId) ?? []
      list.push({ ...project, isRemote: false })
      remoteProjectsByEnvironmentId.set(environmentId, list)
      continue
    }
    localProjects.push({
      ...project,
      isRemote: Boolean(project.isRemote || environmentId)
    })
  }

  return { localProjects, remoteProjectsByEnvironmentId }
}

/** Resolves which host's WakaTime status should be displayed for the active workspace. */
export function resolveActiveWakaTimeTarget(
  activeEnvironmentId: string | null | undefined,
  doesRemoteHostOwn: (envId: string) => boolean
): RuntimeClientTarget {
  if (activeEnvironmentId && doesRemoteHostOwn(activeEnvironmentId)) {
    return { kind: 'environment', environmentId: activeEnvironmentId }
  }
  return { kind: 'local' }
}
