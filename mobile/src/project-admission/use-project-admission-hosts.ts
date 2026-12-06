import { useEffect, useMemo, useState } from 'react'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import {
  MOBILE_CLONE_CANCEL_RUNTIME_CAPABILITY,
  MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY
} from '../../../src/shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { worktreeCreateCapabilityRead } from '../new-workspace/creation/mobile-workspace-create-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** A computer a project can be added on: the paired one (`executionHost` absent) or a server it relays. */
export type ProjectAdmissionHost = {
  key: string
  executionHost?: ExecutionHostId
  client: RpcClient
  label: string
  supportsCloneCancel?: boolean
}

async function projectCapabilities(client: RpcClient): Promise<readonly string[]> {
  const status = await worktreeCreateCapabilityRead
    .request(client)
    .then((reply) => worktreeCreateCapabilityRead.interpret(reply))
    .catch(() => null)
  return status?.accepted ? (status.value.capabilities ?? []) : []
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
  /** Kept by content by the caller: a rebuilt but equal map would rebuild every host. */
  serverLabels: ReadonlyMap<ExecutionHostId, string>
  active: boolean
}): ProjectAdmissionHost[] {
  const { client, label, capabilities, serverClients, serverLabels, active } = args
  const pairedAdmits = capabilities.includes(MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY)
  const pairedCanCancel = capabilities.includes(MOBILE_CLONE_CANCEL_RUNTIME_CAPABILITY)
  // A non-null entry records the client that advertised cancellation.
  const [serversAdmitting, setServersAdmitting] = useState<
    ReadonlyMap<ExecutionHostId, RpcClient | null>
  >(() => new Map())
  useEffect(() => {
    if (!active || !pairedAdmits || serverClients.size === 0) {
      return
    }
    let live = true
    // Status replies are shared with the create form, so this is usually no new request.
    void Promise.all(
      [...serverClients].map(
        async ([id, serverClient]): Promise<[ExecutionHostId, RpcClient | null] | null> => {
          const caps = await projectCapabilities(serverClient)
          return caps.includes(MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY)
            ? [id, caps.includes(MOBILE_CLONE_CANCEL_RUNTIME_CAPABILITY) ? serverClient : null]
            : null
        }
      )
    ).then((entries) => {
      if (live) {
        setServersAdmitting(new Map(entries.filter((entry) => entry !== null)))
      }
    })
    return () => {
      live = false
    }
  }, [active, pairedAdmits, serverClients])

  const paired = useMemo<ProjectAdmissionHost | null>(
    () =>
      pairedAdmits && client
        ? { key: 'paired', client, label, supportsCloneCancel: pairedCanCancel }
        : null,
    [client, label, pairedAdmits, pairedCanCancel]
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
        label: serverLabels.get(id) ?? id,
        supportsCloneCancel: pairedCanCancel && serversAdmitting.get(id) === serverClient
      }))
    return [paired, ...servers]
  }, [paired, pairedCanCancel, serverClients, serverLabels, serversAdmitting])
}
