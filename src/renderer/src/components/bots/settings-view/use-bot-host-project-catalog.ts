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
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { CATALOG_READ_TIMEOUTS } from '@/store/projects/project-host-routing'

export type BotHostProjectCatalog = {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly projects: readonly Project[]
}

type HostCatalogState = BotHostProjectCatalog & {
  readonly hostId: ExecutionHostId
  readonly epoch: number
}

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
  // 流恢复会让 generation 前进但主机仍在线；旧读取被丢弃后必须重新读取，否则会一直停在 loading。
  const [epoch, setEpoch] = useState(0)
  const [state, setState] = useState<HostCatalogState>(() => ({ hostId, epoch: 0, ...LOADING }))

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
    if (offline) {
      return
    }
    const generation = botHostGeneration(hostId)
    let current = true
    setState({ hostId, epoch, ...LOADING })
    void readHostProjects(hostId).then((projects) => {
      // A read sent before the host went away or came back says nothing about it now.
      if (!current || botHostGeneration(hostId) !== generation) {
        return
      }
      setState(
        projects ? { hostId, epoch, status: 'ready', projects } : { hostId, epoch, ...UNAVAILABLE }
      )
    })
    return () => {
      current = false
    }
  }, [hostId, offline, epoch])

  if (offline) {
    return UNAVAILABLE
  }
  return state.hostId === hostId && state.epoch === epoch ? state : LOADING
}
