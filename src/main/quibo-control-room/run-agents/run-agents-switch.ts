import { z } from 'zod'
import type { QuiboRunAgentsSwitch } from '../../../shared/quibo/run-agents-switch'
import { friendlyEngineError, resolveOrg } from '../control-room-service'
import { EngineClientError, engineConnect, engineRpc } from '../engine-http-client'
import { EngineClaimsSchema, EngineMachinesSchema } from '../engine-records'
import { readOrgEngineToken } from '../org-registry'
import { CannotSealError, canSealSecrets } from '../organisation-secrets/secret-sealing'
import { confirmOwner } from './confirm-owner'
import { createOwnerKey, proveOwner } from './owner-key-file'

const ANOTHER_COMPUTER = 'Change it from another computer of this organisation.'

/** A reason the owner can act on. */
class Refusal extends Error {}

type Found = {
  call: <T>(method: string, schema: z.ZodType<T>, args?: unknown[]) => Promise<T>
  machineId: string
  /** Whether this computer's token still speaks for a person. */
  person: boolean
}

async function findEngine(orgName: string): Promise<Found | string> {
  const org = await resolveOrg(orgName)
  if (!org) {
    return 'Organisation not found on this computer.'
  }
  const token = await readOrgEngineToken(org.engineTokenFile)
  if (!token) {
    return 'This organisation engine is not connected yet.'
  }
  const { actor } = await engineConnect(org.engineUrl, token)
  return actor?.machineId
    ? {
        call: (method, schema, args = []) => engineRpc(org.engineUrl, token, method, schema, args),
        machineId: actor.machineId,
        person: actor.kind === 'person'
      }
    : 'This organisation engine does not know this computer.'
}

async function readSwitch(orgName: string, problem?: string): Promise<QuiboRunAgentsSwitch> {
  try {
    const found = await findEngine(orgName)
    if (typeof found === 'string') {
      return { status: 'unavailable', error: found }
    }
    const [machines, claims] = await Promise.all([
      found.call('machines.list', EngineMachinesSchema),
      found.call('claims.list', EngineClaimsSchema)
    ])
    const machine = machines.find(({ id }) => id === found.machineId)
    if (!machine) {
      return {
        status: 'unavailable',
        error: 'This organisation engine does not know this computer.'
      }
    }
    const enabled = Boolean(machine.runAgents)
    return {
      status: 'ready',
      enabled,
      finishing: enabled ? 0 : claims.filter((claim) => claim.machineId === machine.id).length,
      ...(problem ? { problem } : {})
    }
  } catch (error) {
    return { status: 'unavailable', error: problem ?? friendlyEngineError(error) }
  }
}

export const getQuiboRunAgents = (orgName: string): Promise<QuiboRunAgentsSwitch> =>
  readSwitch(orgName)

async function confirm(orgName: string, enabled: boolean): Promise<void> {
  const answer = await confirmOwner(
    enabled
      ? `let agents take tickets of ${orgName} on this computer`
      : `stop agents from taking tickets of ${orgName} on this computer`
  )
  if (answer === 'unsupported') {
    throw new Refusal(`This computer cannot ask its owner to confirm. ${ANOTHER_COMPUTER}`)
  }
  if (answer === 'refused') {
    throw new Refusal('It was not confirmed, so nothing changed.')
  }
}

async function change(orgName: string, enabled: boolean): Promise<void> {
  const found = await findEngine(orgName)
  if (typeof found === 'string') {
    throw new Refusal(found)
  }
  const { call, machineId, person } = found
  if (enabled) {
    if (!person) {
      throw new Refusal('Agents are still finishing here. Turn it on again when they are done.')
    }
    if (!canSealSecrets()) {
      throw new CannotSealError()
    }
    await confirm(orgName, enabled)
    // Before agents start, because after that only this key can stop them from here.
    await call('machines.setOwnerKey', z.unknown(), [machineId, await createOwnerKey(machineId)])
    await call('machines.setRunAgents', z.unknown(), [machineId, true])
    return
  }
  await confirm(orgName, enabled)
  const proof = person ? null : await proveOwner(machineId)
  if (!person && !proof) {
    throw new Refusal(`Agents were not turned on from this app. ${ANOTHER_COMPUTER}`)
  }
  await call('machines.setRunAgents', z.unknown(), [machineId, false, ...(proof ? [proof] : [])])
}

let changing = false

/** Changes it after the system confirmed the owner. One prompt at a time. */
export async function setQuiboRunAgents(
  orgName: string,
  enabled: boolean
): Promise<QuiboRunAgentsSwitch> {
  if (changing) {
    return readSwitch(orgName, 'This computer is already asking its owner to confirm a change.')
  }
  changing = true
  try {
    await change(orgName, enabled)
  } catch (error) {
    if (error instanceof EngineClientError && error.code === 'not-found') {
      return { status: 'needs-update', part: 'engine' }
    }
    const known = error instanceof Refusal || error instanceof CannotSealError
    return await readSwitch(orgName, known ? error.message : friendlyEngineError(error))
  } finally {
    changing = false
  }
  return settled(orgName, enabled)
}

/** The engine replaces this computer's token a moment after agents stop. */
async function settled(orgName: string, enabled: boolean): Promise<QuiboRunAgentsSwitch> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const saved = await readSwitch(orgName)
    if (saved.status === 'ready' && saved.enabled === enabled) {
      return saved
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return readSwitch(orgName)
}
