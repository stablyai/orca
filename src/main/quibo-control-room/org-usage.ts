import { QuiboEngineUsageSchema } from '../../shared/quibo/control-room-schemas'
import type {
  QuiboUsageGroup,
  QuiboUsageGrouping,
  QuiboUsageReport
} from '../../shared/quibo/control-room-types'
import type { QuiboGetUsageArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { friendlyEngineError, resolveOrg } from './control-room-service'
import { EngineClientError, engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

/** An organisation's token and cost totals, each grouping as its engine sums it. */
export async function getQuiboUsage(
  { orgName, from }: QuiboGetUsageArgs,
  userDataPath?: string
): Promise<QuiboUsageReport> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { status: 'unavailable', error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { status: 'unavailable', error: 'This organisation engine is not connected yet.' }
  }
  const read = async (by: QuiboUsageGrouping): Promise<QuiboUsageGroup[]> =>
    (await engineRpc(org.engineUrl, token, 'budget.usage', QuiboEngineUsageSchema, [{ by, from }]))
      .totals
  try {
    const [ticket, agent, model, week] = await Promise.all([
      read('ticket'),
      read('agent'),
      read('model'),
      read('week')
    ])
    return { status: 'ready', currency: 'USD', ticket, agent, model, week }
  } catch (error) {
    // No ticket is asked for by id, so only the call itself can be missing.
    return error instanceof EngineClientError && error.code === 'not-found'
      ? { status: 'needs-update', part: 'engine' }
      : { status: 'unavailable', error: friendlyEngineError(error) }
  }
}
