import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  heldRuntimeEnvironments,
  holdRuntimeEnvironmentAtLaunch,
  markRuntimeEnvironmentManuallyDisconnected
} from '../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import { setSshHoldsPublisher } from '../ssh/application/ssh-holds-changed'
import { adoptLaunchReconnectHolds } from '../ssh/application/ssh-host-user-disconnect'
import {
  declinedSshSignIns,
  recordSshCredentialDeclined,
  recordSshSignInAwaited
} from '../ssh/authentication/ssh-credential-decline'
import {
  disconnectedSshTargets,
  recordSshUserDisconnected
} from '../ssh/connection/ssh-user-disconnect'

const holds = lazyZodSchema(() => {
  const id = z.string().min(1)
  return z.object({
    disconnected: z.array(id),
    servers: z.array(z.object({ id, reason: z.string(), launch: z.boolean() })),
    declined: z.array(z.object({ id, awaitingSignIn: z.boolean() }))
  })
})

/** A valid empty snapshot also supersedes launch opt-outs. Connect may have lifted the last one. */
export function restoreBackendSshHolds(value: unknown): void {
  if (value === undefined) {
    return
  }
  const result = holds.safeParse(value)
  if (!result.success) {
    return
  }
  for (const targetId of result.data.disconnected) {
    recordSshUserDisconnected(targetId)
  }
  for (const server of result.data.servers) {
    if (server.launch) {
      holdRuntimeEnvironmentAtLaunch(server.id, server.reason)
    } else {
      markRuntimeEnvironmentManuallyDisconnected(server.id, server.reason)
    }
  }
  for (const target of result.data.declined) {
    if (target.awaitingSignIn) {
      recordSshSignInAwaited(target.id)
    } else {
      recordSshCredentialDeclined(target.id)
    }
  }
  adoptLaunchReconnectHolds()
}

/** Publish only after all launch holds are in place, never a partial replacement during startup. */
export function publishBackendSshHolds(
  send: (value: z.infer<typeof holds>) => void,
  signal: AbortSignal
): void {
  signal.throwIfAborted()
  const publish = (): void =>
    send({
      disconnected: disconnectedSshTargets(),
      servers: heldRuntimeEnvironments(),
      declined: declinedSshSignIns()
    })
  setSshHoldsPublisher(publish)
  signal.addEventListener('abort', () => setSshHoldsPublisher(undefined), { once: true })
  publish()
}
