import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

/** A renderer-owned document identity: stable across session-token renewal, new on replacement. */
export function newPluginFrameInstanceId(): string {
  return createNonSecureContextUuid()
}
