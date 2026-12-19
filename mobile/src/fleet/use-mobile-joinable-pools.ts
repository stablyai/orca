import { useEffect, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { JoinablePoolDetails } from '../../../src/shared/orchestration/worker-join/worker-join-contract'
import { joinablePoolList } from './worker-join-operations'
import { readJoinablePools } from './worker-join-readers'

/** The coordinator's joinable pools only, re-read when the fleet snapshot changes; null while unread. */
export function useMobileJoinablePools(
  client: RpcClient | null,
  revision: string | null
): JoinablePoolDetails[] | null {
  const [pools, setPools] = useState<JoinablePoolDetails[] | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    void joinablePoolList
      .request(client, {})
      .then((result) => readJoinablePools(joinablePoolList.interpret(result)))
      .catch(() => null)
      .then((items) => {
        if (live) {
          setPools(items)
        }
      })
    return () => {
      live = false
    }
  }, [client, revision])
  return pools
}
