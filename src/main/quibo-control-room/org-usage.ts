import type { ZodType } from 'zod'
import {
  QuiboEngineUsageSchema,
  QuiboTicketOutcomesSchema
} from '../../shared/quibo/control-room-schemas'
import type {
  QuiboEvalsReport,
  QuiboUsageGroup,
  QuiboUsageGrouping,
  QuiboUsageReport
} from '../../shared/quibo/control-room-types'
import type { QuiboGetUsageArgs } from '../../shared/rpc-contract/quibo/control-room-params'
import { friendlyEngineError, resolveOrg } from './control-room-service'
import { EngineClientError, engineRpc } from './engine-http-client'
import { readOrgEngineToken } from './org-registry'

type EngineCall = <T>(method: string, schema: ZodType<T>, args: unknown[]) => Promise<T>
type NoReport = Exclude<QuiboUsageReport, { status: 'ready' }>

async function readReport<T>(
  orgName: string,
  userDataPath: string | undefined,
  read: (call: EngineCall) => Promise<T>
): Promise<T | NoReport> {
  const org = await resolveOrg(orgName, userDataPath)
  if (!org) {
    return { status: 'unavailable', error: 'Organisation not found on this computer.' }
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return { status: 'unavailable', error: 'This organisation engine is not connected yet.' }
  }
  try {
    return await read((method, schema, args) =>
      engineRpc(org.engineUrl, token, method, schema, args)
    )
  } catch (error) {
    // No ticket is asked for by id, so only the call itself can be missing.
    return error instanceof EngineClientError && error.code === 'not-found'
      ? { status: 'needs-update', part: 'engine' }
      : { status: 'unavailable', error: friendlyEngineError(error) }
  }
}

/** An organisation's token and cost totals, each grouping as its engine sums it. */
export function getQuiboUsage(
  { orgName, from }: QuiboGetUsageArgs,
  userDataPath?: string
): Promise<QuiboUsageReport> {
  return readReport(orgName, userDataPath, async (call): Promise<QuiboUsageReport> => {
    const read = async (by: QuiboUsageGrouping): Promise<QuiboUsageGroup[]> =>
      (await call('budget.usage', QuiboEngineUsageSchema, [{ by, from }])).totals
    const [ticket, agent, model, week] = await Promise.all([
      read('ticket'),
      read('agent'),
      read('model'),
      read('week')
    ])
    return { status: 'ready', currency: 'USD', ticket, agent, model, week }
  })
}

/** What is recorded about each of an organisation's done tickets. */
export function getQuiboEvals(
  { orgName, from }: QuiboGetUsageArgs,
  userDataPath?: string
): Promise<QuiboEvalsReport> {
  return readReport(orgName, userDataPath, async (call): Promise<QuiboEvalsReport> => ({
    status: 'ready',
    tickets: await call('tickets.outcomes', QuiboTicketOutcomesSchema, [{ from }])
  }))
}
