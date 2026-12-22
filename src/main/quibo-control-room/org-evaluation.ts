import { z } from 'zod'
import type { QuiboActionResult } from '../../shared/quibo/control-room-types'
import type { QuiboStartEvaluationArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { friendlyEngineError, resolveOrg } from './control-room-service'
import { engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

/** Asks the engine for one paid evaluation; how it goes is read with the ticket's results. */
export async function startQuiboEvaluation(
  { orgName, ticketId }: QuiboStartEvaluationArgs,
  userDataPath?: string
): Promise<QuiboActionResult> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { ok: false, error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { ok: false, error: 'This organisation engine is not connected yet.' }
  }
  try {
    await engineRpc(org.engineUrl, token, 'evaluations.start', z.unknown(), [ticketId])
    return { ok: true }
  } catch (error) {
    return { ok: false, error: friendlyEngineError(error) }
  }
}
