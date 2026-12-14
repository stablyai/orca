import { z } from 'zod'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

// The steering contract is claimed on the initialize answer, never in `agentCapabilities`.
const steeringSupportSchema = lazyZodSchema(() =>
  z.looseObject({ steering: z.looseObject({ supported: z.literal(true) }) })
)

/** Whether this transport answers `_session/steering`, so a message can join a running prompt. */
export function claimsSessionSteering(initialized: InitializeResponse): boolean {
  return steeringSupportSchema.safeParse(initialized._meta).success
}
