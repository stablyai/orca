import { useCallback } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { ORCHESTRATION_CHAT_MAIL_RETRY_RUNTIME_CAPABILITY } from '../../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type BlockedMailRetryHost = { target: RuntimeClientTarget; sessionId: string }

/** The chat's Retry for mail it refused to start for; undefined without a host or when its host
 *  predates it. This window's own host always has it. */
export function useBlockedMailRetry(
  host: BlockedMailRetryHost | undefined
): (() => Promise<boolean>) | undefined {
  const environmentId = host?.target.kind === 'environment' ? host.target.environmentId : null
  const sessionId = host?.sessionId
  const remote = useRuntimeEnvironmentCapability(
    environmentId,
    ORCHESTRATION_CHAT_MAIL_RETRY_RUNTIME_CAPABILITY
  )
  const retry = useCallback(
    (): Promise<boolean> =>
      callRuntimeRpc<unknown>(
        environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
        'orchestration.chatMailRetry',
        { sessionId },
        { suppressFeatureInteraction: true }
      ).then(
        (reply) =>
          typeof reply === 'object' &&
          reply !== null &&
          'attempted' in reply &&
          reply.attempted === true,
        // An older relay's method_not_found, a refusal or a lost host: nothing was retried.
        () => false
      ),
    [environmentId, sessionId]
  )
  return host && (environmentId === null || remote) ? retry : undefined
}
