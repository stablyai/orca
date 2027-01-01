// Reads the project list of the host that runs a bot from that host, not from the merged
// all-host store: twin hosts can share a project id, and the merged rows carry this computer's
// display names and secret declarations for it.
import { useEffect, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Project } from '#shared/project/project-types'
import { adoptEndpointProjectCatalog } from '#shared/project/catalog/endpoint-catalog-adoption'
import { botHostTarget } from '@/lib/bot-hosts'
import { botHostGeneration } from '@/lib/bot-host-link-read'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { CATALOG_READ_TIMEOUTS } from '@/store/projects/project-host-routing'

export type BotHostProjectCatalog = {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly projects: readonly Project[]
}

type HostCatalogState = BotHostProjectCatalog & { readonly hostId: ExecutionHostId }

const LOADING: BotHostProjectCatalog = { status: 'loading', projects: [] }
const UNAVAILABLE: BotHostProjectCatalog = { status: 'unavailable', projects: [] }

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
      {},
      CATALOG_READ_TIMEOUTS
    )
    return adoptEndpointProjectCatalog(target, response.projects, []).projects
  } catch {
    // An unreachable host or a host that refuses the read leaves no catalog to offer.
    return null
  }
}

export function useBotHostProjectCatalog(hostId: ExecutionHostId): BotHostProjectCatalog {
  const offline = useBotHostOffline(hostId)
  const [state, setState] = useState<HostCatalogState>({ hostId, ...LOADING })

  useEffect(() => {
    if (offline) {
      return
    }
    const generation = botHostGeneration(hostId)
    let current = true
    setState({ hostId, ...LOADING })
    void readHostProjects(hostId).then((projects) => {
      // A read sent before the host went away or came back says nothing about it now.
      if (!current || botHostGeneration(hostId) !== generation) {
        return
      }
      setState(projects ? { hostId, status: 'ready', projects } : { hostId, ...UNAVAILABLE })
    })
    return () => {
      current = false
    }
  }, [hostId, offline])

  if (offline) {
    return UNAVAILABLE
  }
  return state.hostId === hostId ? state : LOADING
}
