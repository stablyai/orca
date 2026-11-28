import { useEffect, useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { worktreeCreateCapabilityRead } from '../new-workspace/creation/mobile-workspace-create-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useKeptByKey } from '../hooks/use-kept-by-key'

/** A computer a project can be added on: the paired one (`executionHost` absent) or a server it relays. */
export type ProjectAdmissionHost = {
  key: string
  executionHost?: ExecutionHostId
  client: RpcClient
  label: string
}

async function admitsProjects(client: RpcClient): Promise<boolean> {
  const status = await worktreeCreateCapabilityRead
    .request(client)
    .then((reply) => worktreeCreateCapabilityRead.interpret(reply))
    .catch(() => null)
  return (
    status?.accepted === true &&
    (status.value.capabilities ?? []).includes(MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY)
  )
}

/**
 * The computers that take a new project from this phone. A relayed server also needs the paired
 * computer to forward the calls, so its servers count only when that computer admits them itself.
 */
export function useProjectAdmissionHosts(args: {
  client: RpcClient | null
  label: string
  capabilities: readonly string[]
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient>
  serverLabels: ReadonlyMap<ExecutionHostId, string>
  active: boolean
}): ProjectAdmissionHost[] {
  const { client, label, capabilities, serverClients, serverLabels, active } = args
  const pairedAdmits = capabilities.includes(MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY)
  const [serversAdmitting, setServersAdmitting] = useState<ReadonlySet<ExecutionHostId>>(
    () => new Set()
  )
  useEffect(() => {
    if (!active || !pairedAdmits || serverClients.size === 0) {
      return
    }
    let live = true
    // Status replies are shared with the create form, so this is usually no new request.
    void Promise.all(
      [...serverClients].map(async ([id, serverClient]) =>
        (await admitsProjects(serverClient)) ? id : null
      )
    ).then((ids) => {
      if (live) {
        setServersAdmitting(new Set(ids.filter((id): id is ExecutionHostId => id !== null)))
      }
    })
    return () => {
      live = false
    }
  }, [active, pairedAdmits, serverClients])

  // The relay feed rebuilds its label map every poll; equal labels must not rebuild the hosts (and refetch their groups).
  const labels = useKeptByKey(
    [...serverLabels].map(([id, name]) => `${id}\t${name}`).join('\n'),
    serverLabels
  )
  const paired = useMemo<ProjectAdmissionHost | null>(
    () => (pairedAdmits && client ? { key: 'paired', client, label } : null),
    [client, label, pairedAdmits]
  )
  return useMemo(() => {
    if (!paired) {
      return []
    }
    const servers = [...serverClients]
      .filter(([id]) => serversAdmitting.has(id))
      .map(([id, serverClient]) => ({
        key: id,
        executionHost: id,
        client: serverClient,
        label: labels.get(id) ?? id
      }))
    return [paired, ...servers]
  }, [labels, paired, serverClients, serversAdmitting])
}
