import { randomUUID } from 'node:crypto'
import type { QuiboOrgSnapshot } from '../../../shared/quibo/control-room-types'
import type {
  QuiboRevealedSecret,
  QuiboSecretAddress,
  QuiboSecrets,
  QuiboSecretsRefusal,
  QuiboSecretSummary
} from '../../../shared/quibo/organisation-secrets'
import { isAllowedProjectSecretEnvName } from '../../credentials/project-secrets/project-runtime-secret-env'
import { getQuiboOrgSnapshot } from '../control-room-service'
import { readBrokerSettings } from '../credential-broker/broker-settings'
import { listOrganisationIdentities, type OrganisationIdentity } from '../org-stable-ids'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { organisationAppIds } from './organisation-apps'
import {
  appSharing,
  deliverSecrets,
  describeAppDelivery,
  withdrawDeliveries
} from './secret-delivery'
import {
  changeSecretFile,
  isSameSecret,
  readSecretFile,
  SecretFileError,
  type SecretFile
} from './secret-file'
import {
  CannotSealError,
  canSealSecrets,
  openSecret,
  sealSecret,
  type SecretScope
} from './secret-sealing'

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Another organisation may have taken one of the apps since. */
const APP_LISTS_STALE_MS = 5 * 60_000

type Listing = { orgName: string; projectId?: string }

class Refusal extends Error {
  constructor(readonly reason: QuiboSecretsRefusal) {
    super(reason)
  }
}

// Only a reason leaves this module; an underlying message could quote what was being saved.
function refusalOf(error: unknown): QuiboSecretsRefusal {
  if (error instanceof Refusal) {
    return error.reason
  }
  return error instanceof CannotSealError ? 'cannot-seal' : 'file'
}

async function readOrgs(orgName: string): Promise<{ orgId: string; orgs: OrganisationIdentity[] }> {
  const orgs = await listOrganisationIdentities()
  const orgId = orgs.find(({ name }) => name === orgName)?.id
  if (!orgId) {
    throw new Refusal('no-organisation')
  }
  return { orgId, orgs }
}

const scopeOf = (orgId: string, { app, name }: QuiboSecretAddress): SecretScope => ({
  orgId,
  projectId: app?.projectId ?? null,
  environment: app?.environment ?? null,
  name: name.trim()
})

/** Throws when it cannot be read, so that nothing is given out by mistake. */
const guardedOrgs = async (): Promise<string[]> =>
  (await readBrokerSettings()).organisations.map(({ orgId }) => orgId)

const hasOrganisationSecrets = (
  { secrets, deliveries, heldBack }: SecretFile,
  guardedOrgIds: readonly string[]
): boolean =>
  guardedOrgIds.length > 0 ||
  deliveries.length > 0 ||
  Boolean(heldBack?.length) ||
  secrets.some(({ projectId }) => projectId === null)

function summaries(file: SecretFile, scope: Omit<SecretScope, 'name'>): QuiboSecretSummary[] {
  return file.secrets
    .filter((entry) => isSameSecret({ ...scope, name: entry.name }, entry))
    .map(({ name, updatedAt }) => ({ name, updatedAt }))
    .sort((left, right) => left.name.localeCompare(right.name))
}

let appListsReadAt = 0

/** Reads every organisation's apps again, then gives out or takes back copies. */
async function syncDeliveries(
  runtime: OrcaRuntimeService,
  orgs: readonly OrganisationIdentity[]
): Promise<boolean> {
  const lists = await Promise.all(
    orgs.map(async ({ name }) =>
      organisationAppIds(await getQuiboOrgSnapshot(name, runtime), runtime)
    )
  )
  appListsReadAt = Date.now()
  return changeSecretFile(async (file, save) => {
    // Read again: the person may have signed out of one while the lists were read.
    const orgIds = (await listOrganisationIdentities()).map(({ id }) => id)
    file.apps = Object.fromEntries(
      orgs.flatMap(({ id }, index) => {
        const apps = lists[index] ?? file.apps[id]
        return apps && orgIds.includes(id) ? [[id, apps]] : []
      })
    )
    await save()
    return deliverSecrets({
      file,
      save,
      orgIds,
      host: runtime,
      guardedOrgIds: await guardedOrgs()
    })
  })
}

/** After the switch changed. False when some copy could not be given out or taken back. */
export const settleDeliveries = async (runtime: OrcaRuntimeService): Promise<boolean> =>
  syncDeliveries(runtime, await listOrganisationIdentities()).catch(() => false)

/**
 * Takes back the copies of organisations that are no longer saved on this computer. Their sealed
 * secrets stay. False when some copy is still there.
 */
export async function withdrawForgottenOrganisations(
  runtime: OrcaRuntimeService
): Promise<{ complete: boolean }> {
  try {
    return await changeSecretFile(async (file, save) => {
      const guardedOrgIds = await guardedOrgs()
      if (!hasOrganisationSecrets(file, guardedOrgIds)) {
        return { complete: true }
      }
      const orgIds = (await listOrganisationIdentities()).map(({ id }) => id)
      return {
        complete: await withdrawDeliveries({ file, save, orgIds, host: runtime, guardedOrgIds })
      }
    })
  } catch {
    return { complete: false }
  }
}

async function describe(
  { orgName, projectId }: Listing,
  runtime: OrcaRuntimeService,
  delivered?: boolean
): Promise<QuiboSecrets> {
  const { orgId, orgs } = await readOrgs(orgName)
  const orgIds = orgs.map(({ id }) => id)
  if (projectId && !runtime.listProjects().some(({ id }) => id === projectId)) {
    throw new Refusal('no-app')
  }
  return changeSecretFile(async (file, save) => {
    const guardedOrgIds = await guardedOrgs()
    // The person may have just added or removed the app's own value in Orca's list.
    const complete =
      projectId && hasOrganisationSecrets(file, guardedOrgIds)
        ? await deliverSecrets({ file, save, orgIds, host: runtime, projectId, guardedOrgIds })
        : true
    const organisation = summaries(file, { orgId, projectId: null, environment: null })
    const app = projectId
      ? {
          staging: summaries(file, { orgId, projectId, environment: 'staging' }),
          production: summaries(file, { orgId, projectId, environment: 'production' }),
          ...(await describeAppDelivery(
            { file, orgIds, host: runtime },
            projectId,
            organisation.map(({ name }) => name)
          )),
          sharing: appSharing(file, orgIds, orgId, projectId)
        }
      : null
    // Until every list was read once, an app could belong to two organisations.
    const appsUnread = organisation.length > 0 && orgIds.some((id) => !file.apps[id])
    return {
      status: 'ready',
      canSeal: canSealSecrets(),
      guarded: guardedOrgIds.includes(orgId),
      organisation,
      app,
      deliveryIncomplete: appsUnread || !(complete && (delivered ?? true))
    }
  })
}

async function answer(run: () => Promise<QuiboSecrets>): Promise<QuiboSecrets> {
  try {
    return await run()
  } catch (error) {
    return { status: 'refused', reason: refusalOf(error) }
  }
}

export const listQuiboSecrets = (
  listing: Listing,
  runtime: OrcaRuntimeService
): Promise<QuiboSecrets> => answer(() => describe(listing, runtime))

/** Saves or, with a null value, deletes one secret, then answers with the names. */
async function change(
  address: QuiboSecretAddress,
  value: string | null,
  runtime: OrcaRuntimeService
): Promise<QuiboSecrets> {
  const { orgId, orgs } = await readOrgs(address.orgName)
  const scope = scopeOf(orgId, address)
  if (value !== null) {
    if (!ENV_NAME.test(scope.name) || !isAllowedProjectSecretEnvName(scope.name)) {
      throw new Refusal('name')
    }
    if (scope.projectId && !runtime.listProjects().some(({ id }) => id === scope.projectId)) {
      throw new Refusal('no-app')
    }
  }
  const sealed = value === null ? null : await sealSecret(scope, value)
  await changeSecretFile(async (file, save) => {
    file.secrets = file.secrets.filter((entry) => !isSameSecret(entry, scope))
    if (sealed !== null) {
      file.secrets.push({ ...scope, sealed, revision: randomUUID(), updatedAt: Date.now() })
    }
    await save()
  })
  const delivered = scope.projectId ? true : await syncDeliveries(runtime, orgs).catch(() => false)
  return describe(
    { orgName: address.orgName, projectId: scope.projectId ?? undefined },
    runtime,
    delivered
  )
}

export const setQuiboSecret = (
  { value, ...address }: QuiboSecretAddress & { value: string },
  runtime: OrcaRuntimeService
): Promise<QuiboSecrets> => answer(() => change(address, value, runtime))

export const deleteQuiboSecret = (
  address: QuiboSecretAddress,
  runtime: OrcaRuntimeService
): Promise<QuiboSecrets> => answer(() => change(address, null, runtime))

/** For the window's own process only: no RPC may answer with a value. */
export async function revealQuiboSecret(address: QuiboSecretAddress): Promise<QuiboRevealedSecret> {
  try {
    const { orgId } = await readOrgs(address.orgName)
    const scope = scopeOf(orgId, address)
    const kept = (await readSecretFile()).secrets.find((entry) => isSameSecret(entry, scope))
    return kept ? { value: await openSecret(scope, kept.sealed) } : { refused: 'missing' }
  } catch (error) {
    return { refused: refusalOf(error) }
  }
}

/** Called with each reading of an organisation, so an app that joins or leaves is noticed. */
export async function noticeOrganisationApps(
  orgName: string,
  snapshot: QuiboOrgSnapshot,
  runtime: OrcaRuntimeService
): Promise<void> {
  try {
    const file = await readSecretFile()
    if (!hasOrganisationSecrets(file, await guardedOrgs())) {
      return
    }
    const { orgId, orgs } = await readOrgs(orgName)
    const apps = await organisationAppIds(snapshot, runtime)
    const changed = apps !== null && apps.join('\n') !== file.apps[orgId]?.join('\n')
    if (changed || Date.now() - appListsReadAt > APP_LISTS_STALE_MS) {
      await syncDeliveries(runtime, orgs)
    }
  } catch (error) {
    if (!(error instanceof SecretFileError)) {
      console.warn('[quibo-secrets] could not check which apps get the organisation secrets')
    }
  }
}
