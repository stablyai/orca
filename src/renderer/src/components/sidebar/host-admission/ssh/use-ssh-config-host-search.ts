import { useRef, useState } from 'react'
import type { SshConfigHostSummary } from '#shared/remote-runtime/ssh/ssh-types'
import { loadSshConfigHostsForPicker } from './add-remote-host-ssh-actions'

/** The hosts found in the user's SSH config for the query typed last. */
export function useSshConfigHostSearch() {
  const [hosts, setHosts] = useState<SshConfigHostSummary[]>([])
  const [totalHostCount, setTotalHostCount] = useState(0)
  const [newHostCount, setNewHostCount] = useState(0)
  const [matchesTruncated, setMatchesTruncated] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const latestSearch = useRef(0)
  const latestQuery = useRef('')

  const load = async (query: string, options?: { refresh?: boolean }) => {
    latestQuery.current = query
    const search = latestSearch.current + 1
    latestSearch.current = search
    setIsLoading(true)
    setLoadError(null)
    const result = await loadSshConfigHostsForPicker(window.api.ssh, {
      query,
      ...(options?.refresh ? { refresh: true } : {})
    })
    if (search !== latestSearch.current) {
      return
    }
    if (result.ok) {
      setHosts(result.result.hosts)
      setTotalHostCount(result.result.totalHostCount)
      setNewHostCount(result.result.newHostCount)
      setMatchesTruncated(result.result.hasMore)
    } else {
      setHosts([])
      setLoadError(result.error)
    }
    setIsLoading(false)
  }

  const reloadCurrent = (options?: { refresh?: boolean }) => load(latestQuery.current, options)

  // A search still running is left to finish, and keeps `isLoading` until it does.
  const clear = () => {
    setHosts([])
    setTotalHostCount(0)
    setNewHostCount(0)
    setMatchesTruncated(false)
    setLoadError(null)
    latestQuery.current = ''
  }

  return {
    clear,
    hosts,
    isLoading,
    load,
    loadError,
    matchesTruncated,
    newHostCount,
    reloadCurrent,
    totalHostCount
  }
}
