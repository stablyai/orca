import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { QuiboAgentSecretSwitch } from '../../../shared/quibo/agent-secret-switch'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { friendlyEngineError } from '../control-room-service'
import { EngineClientError, engineRpc } from '../engine-http-client'
import { listConfiguredOrgs, readOrgEngineToken } from '../org-registry'
import { readOrganisationIds } from '../org-stable-ids'
import { settleDeliveries } from '../organisation-secrets/organisation-secrets-service'
import { readSecretFile } from '../organisation-secrets/secret-file'
import { canSealSecrets } from '../organisation-secrets/secret-sealing'
import { BrokerRefusal } from './broker-request'
import { changeBrokerSettings, readBrokerSettings } from './broker-settings'
import { GITHUB_SECRET, MISSING_SECRET, whileChecking } from './credential-broker'

const CHECK_TIMEOUT_MS = 120_000

const StatusSchema = lazyZodSchema(() =>
  z.object({
    enabled: z.boolean(),
    machineId: z.string().nullable(),
    unsupported: z.string().nullable()
  })
)
const AnswerSchema = lazyZodSchema(() =>
  z.object({ ok: z.boolean(), refused: z.literal(true).optional(), output: z.string() })
)

type Found = { orgId: string; engineUrl: string; token: string }

async function findOrganisation(orgName: string): Promise<Found | string> {
  const orgs = await listConfiguredOrgs()
  const index = orgs.findIndex(({ name }) => name === orgName)
  if (index === -1) {
    return 'Organisation not found on this computer.'
  }
  const { engineUrl, engineTokenFile } = orgs[index]
  const token = await readOrgEngineToken(engineTokenFile)
  return token
    ? { orgId: (await readOrganisationIds(orgs))[index], engineUrl, token }
    : 'This organisation engine is not connected yet.'
}

const isOn = async (orgId: string): Promise<boolean> =>
  (await readBrokerSettings()).organisations.some((entry) => entry.orgId === orgId)

export async function getAgentSecretSwitch(orgName: string): Promise<QuiboAgentSecretSwitch> {
  const found = await findOrganisation(orgName)
  if (typeof found === 'string') {
    return { status: 'unavailable', error: found }
  }
  try {
    const enabled = await isOn(found.orgId)
    // Turning it off must work also while the engine is stopped or older.
    if (!enabled) {
      await engineRpc(found.engineUrl, found.token, 'broker.status', StatusSchema, [])
    }
    return { status: 'ready', enabled }
  } catch (error) {
    return error instanceof EngineClientError && error.code === 'not-found'
      ? { status: 'needs-update', part: 'engine' }
      : { status: 'unavailable', error: friendlyEngineError(error) }
  }
}

/** Off until the credential is saved and one real call with it worked. */
async function turnOn({ orgId, engineUrl, token }: Found): Promise<void> {
  if (!canSealSecrets()) {
    throw new BrokerRefusal('This computer cannot seal secrets, so Quibo has none to use.')
  }
  const saved = (await readSecretFile()).secrets.some(
    (entry) => entry.orgId === orgId && entry.projectId === null && entry.name === GITHUB_SECRET
  )
  if (!saved) {
    throw new BrokerRefusal(MISSING_SECRET)
  }
  const { machineId, unsupported } = await engineRpc(
    engineUrl,
    token,
    'broker.status',
    StatusSchema,
    []
  )
  if (unsupported || !machineId) {
    throw new BrokerRefusal(`${unsupported ?? 'This engine runs no agents'}.`)
  }
  const nonce = randomUUID()
  const repositories = await whileChecking(orgId, nonce, () =>
    engineRpc(engineUrl, token, 'broker.check', AnswerSchema, [nonce], CHECK_TIMEOUT_MS)
  )
  await changeBrokerSettings((settings) => {
    settings.organisations = [
      ...settings.organisations.filter((entry) => entry.orgId !== orgId),
      { orgId, machineId, repositories }
    ]
  })
}

const turnOff = ({ orgId }: Found): Promise<unknown> =>
  changeBrokerSettings((settings) => {
    settings.organisations = settings.organisations.filter((entry) => entry.orgId !== orgId)
  })

export async function setAgentSecretSwitch(
  orgName: string,
  enabled: boolean,
  runtime: OrcaRuntimeService
): Promise<QuiboAgentSecretSwitch> {
  const found = await findOrganisation(orgName)
  if (typeof found === 'string') {
    return { status: 'unavailable', error: found }
  }
  let problem: string | undefined
  try {
    await (enabled ? turnOn(found) : turnOff(found))
    if (!(await settleDeliveries(runtime))) {
      problem = enabled
        ? 'Some terminals can still get a secret. Quibo tries again by itself.'
        : 'Some apps did not get their secrets back yet. Quibo tries again by itself.'
    }
  } catch (error) {
    if (error instanceof EngineClientError && error.code === 'not-found') {
      return { status: 'needs-update', part: 'engine' }
    }
    problem = error instanceof BrokerRefusal ? error.message : friendlyEngineError(error)
  }
  return {
    status: 'ready',
    enabled: await isOn(found.orgId),
    ...(problem ? { problem } : {})
  }
}
