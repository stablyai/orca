import type { ACCOUNT_RUNTIME_CAPABILITIES } from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

export async function assertAccountCapability(
  { client }: HandlerContext,
  capability: (typeof ACCOUNT_RUNTIME_CAPABILITIES)[number]
): Promise<void> {
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The running Orca runtime is too old to add accounts from the CLI. Update or restart Orca and try again.'
    )
  }
}
