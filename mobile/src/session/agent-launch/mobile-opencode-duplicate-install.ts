import { useEffect, useState } from 'react'
import * as z from 'zod'
import {
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../../../src/shared/agent-launch/picker/opencode-duplicate-picker'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

const openCodeDuplicateInstallSchema = z.object({
  duplicate: z.boolean(),
  major: z.union([z.literal(1), z.literal(2), z.null()])
})

export const preflightOpenCodeDuplicateInstallRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'preflight.open-code-duplicate-install',
    method: 'preflight.openCodeDuplicateInstall',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('opencode-duplicate-install', openCodeDuplicateInstallSchema)
  })
)

function bothOpenCodeDetected(detected: readonly unknown[] | null | undefined): boolean {
  return Boolean(detected?.includes('opencode') && detected.includes('opencode2'))
}

/** Older hosts and SSH targets keep both OpenCode rows. */
export async function readMobileOpenCodeDuplicateInstall(
  client: RpcClient,
  detected: readonly unknown[] | null | undefined,
  params?: { worktreeId?: string },
  remote = false
): Promise<OpenCodeDuplicateInstall> {
  if (remote || !bothOpenCodeDetected(detected)) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  try {
    const reply = await preflightOpenCodeDuplicateInstallRead.request(
      client,
      params?.worktreeId ? { worktreeId: params.worktreeId } : undefined
    )
    if (!reply.ok) {
      return OPENCODE_INSTALL_NOT_DUPLICATE
    }
    const value = preflightOpenCodeDuplicateInstallRead.interpret(reply)
    return value.duplicate ? value : OPENCODE_INSTALL_NOT_DUPLICATE
  } catch {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
}

export function useMobileOpenCodeDuplicateInstall(
  client: RpcClient | null,
  detected: readonly unknown[] | null | undefined,
  worktreeId?: string,
  enabled = true
): OpenCodeDuplicateInstall {
  const both = enabled && Boolean(client) && bothOpenCodeDetected(detected)
  const [install, setInstall] = useState<OpenCodeDuplicateInstall>(OPENCODE_INSTALL_NOT_DUPLICATE)

  useEffect(() => {
    if (!both || !client) {
      setInstall(OPENCODE_INSTALL_NOT_DUPLICATE)
      return
    }
    let cancelled = false
    void readMobileOpenCodeDuplicateInstall(client, detected, { worktreeId }).then((next) => {
      if (!cancelled) {
        setInstall(next)
      }
    })
    return () => {
      cancelled = true
    }
  }, [both, client, detected, worktreeId])

  return both ? install : OPENCODE_INSTALL_NOT_DUPLICATE
}
