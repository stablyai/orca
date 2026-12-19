import { notImplemented, type EngineContext, type ClaimService } from '../contracts'

export function createClaimService(_context: EngineContext): ClaimService {
  return notImplemented<ClaimService>('claims')
}
