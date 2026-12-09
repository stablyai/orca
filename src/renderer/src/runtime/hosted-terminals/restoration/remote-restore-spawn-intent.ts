import type { RestoreSpawnIntent } from '../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { SAVED_RESUME_ORIGIN_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { TERMINAL_SPAWN_INTENT_RUNTIME_CAPABILITY } from '../../../../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { isRuntimeCompatBlockError } from '../../rpc/compatibility/runtime-protocol-compat'
import { runtimeEnvironmentSupportsCapabilities } from '../../rpc/compatibility/runtime-capability-proof'

const OPTIONAL_SPAWN_INTENT = [TERMINAL_SPAWN_INTENT_RUNTIME_CAPABILITY] as const
const SAVED_ORIGIN_CAPABILITY = [SAVED_RESUME_ORIGIN_RUNTIME_CAPABILITY] as const
const RESTORE_CAPABILITIES = [
  TERMINAL_SPAWN_INTENT_RUNTIME_CAPABILITY,
  SAVED_RESUME_ORIGIN_RUNTIME_CAPABILITY
] as const

/** Probes restore intent (optional) and saved-resume origin in a single status check so cold reconnects across >32 hosts never double-probe. */
export async function remoteRestoreCapabilityParams(
  environmentId: string,
  intent: RestoreSpawnIntent | undefined,
  wantsSavedOrigin: boolean
): Promise<{
  spawnIntentParams: { spawnIntent?: RestoreSpawnIntent }
  originOptions: { resumeOrigin?: 'saved' }
}> {
  if (!intent && !wantsSavedOrigin) {
    return { spawnIntentParams: {}, originOptions: {} }
  }
  const capabilities =
    intent && wantsSavedOrigin
      ? RESTORE_CAPABILITIES
      : intent
        ? OPTIONAL_SPAWN_INTENT
        : SAVED_ORIGIN_CAPABILITY
  try {
    const results = await runtimeEnvironmentSupportsCapabilities(
      environmentId,
      capabilities,
      undefined,
      intent ? OPTIONAL_SPAWN_INTENT : undefined
    )
    return {
      spawnIntentParams: intent && results[0] ? { spawnIntent: intent } : {},
      originOptions: wantsSavedOrigin && results[intent ? 1 : 0] ? { resumeOrigin: 'saved' } : {}
    }
  } catch (error) {
    if (wantsSavedOrigin && isRuntimeCompatBlockError(error)) {
      throw error
    }
    // Why: a failed read-only probe proves nothing; an undeclared restore is only ever paced.
    return { spawnIntentParams: {}, originOptions: {} }
  }
}
