// Reads a bot host's project list from that host: twin hosts can share a project id with different names and secrets.
import { useEffect, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Project } from '#shared/project/project-types'
import { adoptEndpointProjectCatalog } from '#shared/project/catalog/endpoint-catalog-adoption'
import { botHostTarget } from '@/lib/bot-hosts'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { CATALOG_READ_TIMEOUTS } from '@/store/projects/project-host-routing'
import { useAppStoreKey } from '@/store/use-app-store-keys'

type BotHostProjectCatalog = {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly projects: readonly Project[]
}

type HostCatalogState = BotHostProjectCatalog & {
  readonly hostId: ExecutionHostId
  readonly epoch: number
}

const LOADING: BotHostProjectCatalog = { status: 'loading', projects: [] }

async function readHostProjects(hostId: ExecutionHostId): Promise<readonly Project[] | null> {
  let target: RuntimeClientTarget
  try {
    target = botHostTarget(hostId)
  } catch {
    return null
  }
  try {
    const response = await callRuntimeRpc<RpcResultByMethod['project.list']>(
      target,
      'project.list',
      { deferInlineIcons: true },
      CATALOG_READ_TIMEOUTS
    )
    return adoptEndpointProjectCatalog(target, response.projects, []).projects
  } catch {
    // An unreachable host or a refused read leaves no catalog to offer.
    return null
  }
}

/** `reads`: false for a bot shared with this person, whose host lists its projects to them another way. */
export function useBotHostProjectCatalog(
  hostId: ExecutionHostId,
  reads: boolean
): BotHostProjectCatalog {
  const offline = useBotHostOffline(hostId)
  // The store follows project edits on every host, so its change means this list may be old.
  const storeProjects = useAppStoreKey('projects')
  // Stream recovery advances the generation while the host stays live, so a discarded read needs a new one.
  const [epoch, setEpoch] = useState(0)
  const [state, setState] = useState<HostCatalogState>(() => ({
    hostId,
    epoch: 0,
    status: 'loading',
    projects: []
  }))

  useEffect(
    () =>
      onBotHostCameBack((cameBackHostId) => {
        if (cameBackHostId === hostId) {
          setEpoch((value) => value + 1)
        }
      }),
    [hostId]
  )

  useEffect(() => {
    if (offline || !reads) {
      return
    }
    const generation = botHostGeneration(hostId)
    let current = true
    // Keep the last list read for this computer while the new read runs or fails.
    setState((previous) =>
      previous.hostId === hostId && previous.epoch === epoch && previous.status === 'ready'
        ? previous
        : {
            hostId,
            epoch,
            status: 'loading',
            projects: previous.hostId === hostId ? previous.projects : []
          }
    )
    void readHostProjects(hostId).then((projects) => {
      // A read sent before the host went away or came back says nothing about it now.
      if (!current || botHostGeneration(hostId) !== generation) {
        return
      }
      setState((previous) => {
        if (projects) {
          return { hostId, epoch, status: 'ready', projects }
        }
        if (previous.hostId !== hostId) {
          return { hostId, epoch, status: 'unavailable', projects: [] }
        }
        // A failed re-read keeps the list this connection already answered with.
        return previous.epoch === epoch && previous.status === 'ready'
          ? previous
          : { hostId, epoch, status: 'unavailable', projects: previous.projects }
      })
    })
    return () => {
      current = false
    }
  }, [hostId, offline, reads, epoch, storeProjects])

  if (state.hostId !== hostId) {
    return LOADING
  }
  if (offline) {
    return { status: 'unavailable', projects: state.projects }
  }
  if (state.epoch !== epoch) {
    return { status: 'loading', projects: state.projects }
  }
  return state
}
