import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  inCredentialFileOrder,
  replaceCredentialMetadataFile
} from '../credentials/credential-file-io'
import { listConfiguredOrgs, type ConfiguredQuiboOrg } from './org-registry'

const IdentitySchema = lazyZodSchema(() =>
  z.object({
    id: z.string().regex(/^org-[a-f0-9-]+$/),
    engineUrl: z.string(),
    engineTokenFile: z.string(),
    name: z.string()
  })
)
const FileSchema = lazyZodSchema(() =>
  z.object({ version: z.literal(1), organisations: z.array(IdentitySchema) })
)
type Identity = z.infer<typeof IdentitySchema>
type OrgFacts = Pick<ConfiguredQuiboOrg, 'engineUrl' | 'engineTokenFile' | 'name'>

const FACTS = ['engineUrl', 'engineTokenFile', 'name'] as const

function identitiesPath(): string {
  return join(homedir(), '.orca', 'quibo-organisation-ids.json')
}

async function readIdentities(): Promise<Identity[]> {
  let raw: string
  try {
    raw = await readFile(identitiesPath(), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  return FileSchema.parse(JSON.parse(raw)).organisations
}

function factsInCommon(identity: Identity, org: OrgFacts): number {
  return FACTS.filter((fact) => org[fact] !== '' && identity[fact] === org[fact]).length
}

// Hashed from where the engine is, so two processes that meet an organisation first agree on its id.
function newId(org: OrgFacts, taken: ReadonlySet<string>): string {
  const hash = createHash('sha256').update(`${org.engineUrl}\n${org.engineTokenFile}`)
  const id = `org-${hash.digest('hex').slice(0, 24)}`
  return taken.has(id) ? `org-${randomUUID()}` : id
}

/**
 * An engine reports no organisation id, so one is kept here. An organisation keeps its id while two of
 * its address, token file and name stay the same; one replaced at the same address gets a new id.
 */
export function matchOrganisationIds(
  known: readonly Identity[],
  orgs: readonly OrgFacts[]
): { ids: string[]; identities: Identity[]; changed: boolean } {
  const identities = known.map((identity) => ({ ...identity }))
  const used = new Set<Identity>()
  const matched = new Map<OrgFacts, Identity>()
  for (const common of [3, 2]) {
    for (const org of orgs) {
      const identity = matched.has(org)
        ? undefined
        : identities.find((entry) => !used.has(entry) && factsInCommon(entry, org) === common)
      if (identity) {
        used.add(identity)
        matched.set(org, identity)
      }
    }
  }
  let changed = false
  const ids = orgs.map((org) => {
    const { engineUrl, engineTokenFile, name } = org
    const identity = matched.get(org)
    if (!identity) {
      const id = newId(org, new Set(identities.map((entry) => entry.id)))
      identities.push({ id, engineUrl, engineTokenFile, name })
      changed = true
      return id
    }
    if (FACTS.some((fact) => identity[fact] !== org[fact])) {
      Object.assign(identity, { engineUrl, engineTokenFile, name })
      changed = true
    }
    return identity.id
  })
  return { ids, identities, changed }
}

/** The id of each organisation, in order. Throws when the saved ids cannot be read or written. */
export function readOrganisationIds(orgs: readonly OrgFacts[]): Promise<string[]> {
  if (orgs.length === 0) {
    return Promise.resolve([])
  }
  const path = identitiesPath()
  return inCredentialFileOrder(path, async () => {
    const { ids, identities, changed } = matchOrganisationIds(await readIdentities(), orgs)
    if (changed) {
      await mkdir(join(homedir(), '.orca'), { recursive: true })
      await replaceCredentialMetadataFile(
        path,
        JSON.stringify({ version: 1, organisations: identities }, null, 2)
      )
    }
    return ids
  })
}

export type OrganisationIdentity = { id: string; name: string }

export async function listOrganisationIdentities(
  userDataPath?: string
): Promise<OrganisationIdentity[]> {
  const orgs = await listConfiguredOrgs(userDataPath)
  const ids = await readOrganisationIds(orgs)
  return orgs.map(({ name }, index) => ({ id: ids[index], name }))
}
