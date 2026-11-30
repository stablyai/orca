// Facts New bot's Computer list reads about each paired server: its Orca account (the bot runs as
// it), and whether the server-update dialog can update it.
import { useEffect, useRef, useState } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { useRemoteServerUpdateActionable } from '@/runtime/hosts/updates/use-remote-server-update-actionable'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { OrcaAccountServerStatus } from '../../../../shared/orca-account-server-sign-in'

const NO_ACCOUNTS: ReadonlyMap<string, string | null> = new Map()

/** Each paired server's Orca account by environment id, read once per open; null when signed out or it can't say. */
export function useServerAccounts(
  environmentIds: readonly string[],
  open: boolean
): ReadonlyMap<string, string | null> {
  const [accounts, setAccounts] = useState(NO_ACCOUNTS)
  const asked = useRef(new Set<string>())
  const generation = useRef(0)
  const key = environmentIds.join('\n')
  useEffect(() => {
    if (!open) {
      generation.current += 1
      asked.current = new Set()
      setAccounts(NO_ACCOUNTS)
      return
    }
    const current = generation.current
    for (const environmentId of key ? key.split('\n') : []) {
      if (asked.current.has(environmentId)) {
        continue
      }
      asked.current.add(environmentId)
      const target = botHostTarget(toRuntimeExecutionHostId(environmentId))
      void callRuntimeRpc<OrcaAccountServerStatus>(target, 'orcaAccount.status')
        .then(
          (status) => (status.state === 'signed-in' ? (status.email ?? null) : null),
          // An older server can't say; nothing is shown rather than a guess.
          () => null
        )
        .then((email) => {
          if (generation.current === current) {
            setAccounts((previous) => new Map(previous).set(environmentId, email))
          }
        })
    }
  }, [key, open])
  return accounts
}

/** Whether the server-update dialog can update a server; any other phase would end on "up to date". */
export function useServerUpdatable(): (environmentId: string) => boolean {
  const remoteServerUpdates = useAppStore((s) => s.remoteServerUpdates)
  const actionable = useRemoteServerUpdateActionable()
  return (environmentId) => actionable(remoteServerUpdates.get(environmentId))
}
