import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type {
  NotionAssignConnectionResult,
  NotionOrganisationScope
} from '../../shared/notion/notion-types'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  inCredentialFileOrder,
  replaceCredentialMetadataFile
} from '../credentials/credential-file-io'
import {
  listOrganisationIdentities,
  type OrganisationIdentity
} from '../quibo-control-room/org-stable-ids'
import {
  copySharedConnection,
  deleteNotionConnection,
  readNotionConnection
} from './credential-store'
import { NotionApiError } from './notion-api-error'
import { mappingsPath, notionOrganisationsDir, SHARED_SLOT, type NotionSlot } from './notion-slot'
import { copySharedMappings } from './task-mapping-store'

const IndexSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    /** The organisation that took over the shared connection; null until the user chooses. */
    sharedOwner: z.string().nullable(),
    /** Organisations that read their own slot, connected or not. */
    own: z.array(z.string())
  })
)
type ConnectionIndex = z.infer<typeof IndexSchema>

function indexPath(): string {
  return join(notionOrganisationsDir(), 'connections.json')
}

async function readIndex(): Promise<ConnectionIndex> {
  let raw: string
  try {
    raw = await readFile(indexPath(), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, sharedOwner: null, own: [] }
    }
    throw error
  }
  try {
    return IndexSchema.parse(JSON.parse(raw))
  } catch {
    // Reading it as empty would show the shared connection to every organisation again.
    throw new NotionApiError(
      `The Notion connections of your organisations are unreadable. Fix ${indexPath()}.`
    )
  }
}

/** The one write that changes which files an organisation reads. */
async function writeIndex(index: ConnectionIndex): Promise<void> {
  await mkdir(notionOrganisationsDir(), { recursive: true, mode: 0o700 })
  await replaceCredentialMetadataFile(indexPath(), JSON.stringify(index, null, 2))
}

function inIndexOrder<T>(run: () => Promise<T>): Promise<T> {
  return inCredentialFileOrder(`${indexPath()}.registry`, run)
}

const withOwn = (index: ConnectionIndex, id: string): ConnectionIndex => ({
  ...index,
  own: index.own.includes(id) ? index.own : [...index.own, id]
})

export async function requireOrganisation(id: string): Promise<OrganisationIdentity[]> {
  const organisations = await listOrganisationIdentities()
  if (!organisations.some((entry) => entry.id === id)) {
    throw new NotionApiError('This organisation is not on this computer.')
  }
  return organisations
}

async function usesShared(index: ConnectionIndex, id: string): Promise<boolean> {
  return (
    index.sharedOwner === null &&
    !index.own.includes(id) &&
    (await readNotionConnection(SHARED_SLOT)) !== null
  )
}

/** The files a request reads. Without an organisation it is the shared slot, as before organisations. */
export async function resolveNotionSlot(organisationId: string | undefined): Promise<NotionSlot> {
  if (organisationId === undefined) {
    return SHARED_SLOT
  }
  await requireOrganisation(organisationId)
  return (await usesShared(await readIndex(), organisationId)) ? SHARED_SLOT : organisationId
}

/** Reads no secret, so status checks never unlock the keychain. */
export async function readOrganisationScope(organisationId: string): Promise<{
  slot: NotionSlot
  scope: NotionOrganisationScope
  candidates?: OrganisationIdentity[]
}> {
  const organisations = await requireOrganisation(organisationId)
  const index = await readIndex()
  if (!(await usesShared(index, organisationId))) {
    return { slot: organisationId, scope: 'own' }
  }
  const candidates = organisations.filter(({ id }) => !index.own.includes(id))
  return {
    slot: SHARED_SLOT,
    scope: 'shared',
    ...(organisations.length > 1 ? { candidates } : {})
  }
}

/** Runs `save` on the organisation's own slot, then makes the organisation read that slot. */
export async function saveOwnConnection(
  organisationId: string,
  save: (slot: NotionSlot) => Promise<void>
): Promise<void> {
  await inIndexOrder(async () => {
    const index = await readIndex()
    if (!index.own.includes(organisationId)) {
      // What an interrupted assignment left behind.
      await rm(mappingsPath(organisationId), { force: true })
    }
    await save(organisationId)
    await writeIndex(withOwn(index, organisationId))
  })
}

/** Leaves the shared connection alone: only this organisation stops using it. */
export async function disconnectOrganisation(organisationId: string): Promise<void> {
  await requireOrganisation(organisationId)
  await inIndexOrder(async () => {
    const index = await readIndex()
    await writeIndex(withOwn(index, organisationId))
    await deleteNotionConnection(organisationId)
  })
}

/** Copies the shared connection to one organisation. The shared files stay, so an older build still works. */
export async function assignSharedConnection(
  organisationId: string
): Promise<NotionAssignConnectionResult> {
  try {
    await requireOrganisation(organisationId)
    return await inIndexOrder(async () => {
      const index = await readIndex()
      if (index.sharedOwner === organisationId) {
        return { ok: true }
      }
      if (!(await usesShared(index, organisationId))) {
        return { ok: false, error: 'This Notion connection already belongs to an organisation.' }
      }
      try {
        await copySharedConnection(organisationId)
        await copySharedMappings(organisationId)
        await writeIndex({ ...withOwn(index, organisationId), sharedOwner: organisationId })
      } catch (error) {
        await deleteNotionConnection(organisationId).catch(() => undefined)
        await rm(mappingsPath(organisationId), { force: true }).catch(() => undefined)
        throw error
      }
      return { ok: true }
    })
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not assign the Notion connection.'
    }
  }
}
