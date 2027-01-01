import { useEffect, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Project } from '#shared/project/project-types'
import { normalizeProjectRows } from '#shared/project/catalog/project-catalog-row-normalization'
import { useBotHostDown } from '@/lib/bot-host-views'
import { callBotRpc } from '@/lib/bot-hosts'
import { useIsSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

/** Undefined while loading, null when the bot's host catalog is unavailable. */
export function useBotProjectBindingCatalog(
  hostId: ExecutionHostId
): readonly Project[] | null | undefined {
  const hostDown = useBotHostDown(hostId)
  const sharedHost = useIsSharedBotHost(hostId)
  const [result, setResult] = useState<{
    hostId: ExecutionHostId
    projects: readonly Project[] | null
  }>()

  useEffect(() => {
    setResult(undefined)
    if (hostDown || sharedHost) {
      return
    }
    let active = true
    const loadProjects = async (): Promise<void> => {
      let projects: readonly Project[] | null
      try {
        // The renderer's merged catalog can have a different copy of this project's metadata.
        const response = await callBotRpc({ hostId }, 'project.list', undefined, {
          timeoutMs: 15_000
        })
        projects = normalizeProjectRows(response.projects)
      } catch {
        projects = null
      }
      if (active) {
        setResult({ hostId, projects })
      }
    }
    void loadProjects()
    return () => {
      active = false
    }
  }, [hostId, hostDown, sharedHost])

  if (hostDown === 'connecting') {
    return undefined
  }
  if (hostDown) {
    return null
  }
  // A shared agent's host refuses project.list to a teammate; never derive projects from the merged catalog.
  if (sharedHost) {
    return null
  }
  return result?.hostId === hostId ? result.projects : undefined
}
