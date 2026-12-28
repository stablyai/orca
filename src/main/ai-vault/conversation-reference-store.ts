import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  ConversationSourceSchema,
  ConversationSelectionSchema,
  conversationReferenceUri,
  type ConversationReference,
  type ConversationReferenceCreate
} from '#shared/conversation-reference'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const SourceGuard = lazyZodSchema(() =>
  z
    .object({
      selection: ConversationSelectionSchema,
      follow: z.enum(['live', 'snapshot']),
      through: z.number().int().nonnegative(),
      digest: z.string().regex(/^[0-9a-f]{64}$/)
    })
    .strict()
)
export type ConversationSourceGuard = z.infer<typeof SourceGuard>

const StoredConversationReference = lazyZodSchema(() =>
  z
    .object({
      source: ConversationSourceSchema,
      guard: SourceGuard.optional(),
      uri: z.string().max(8192).optional(),
      title: z.string().min(1).max(1024),
      agent: z.string().min(1).max(128)
    })
    .strict()
)

export type StoredConversationReference = z.infer<typeof StoredConversationReference>

// Keep old cuts for project-map links. A new reference embeds its guard so older hosts fail closed.
const StoredConversationReferenceCut = lazyZodSchema(() =>
  z.object({
    journalItemId: z.string().min(1).max(512),
    journalEpoch: z.string().min(1).max(512),
    journalSequence: z.number().int().nonnegative(),
    messageCount: z.number().int().nonnegative(),
    /** A range: the first message it reads. Not strict, so an older Orca reads from the start. */
    fromMessage: z.number().int().nonnegative().optional()
  })
)

export type ConversationReferenceCut = z.infer<typeof StoredConversationReferenceCut>

function referenceDirectory(): string {
  return join(getAppEnvironment().getPath('userData'), 'conversation-references')
}

export async function saveConversationReference(
  source: ConversationReferenceCreate,
  agent: string,
  cut?: ConversationReferenceCut,
  guard?: ConversationSourceGuard,
  first?: number
): Promise<ConversationReference> {
  const id = randomUUID()
  const directory = referenceDirectory()
  const uri = conversationReferenceUri(
    id,
    source.executionHostId,
    cut?.messageCount ?? (guard?.follow === 'snapshot' ? guard.through : undefined),
    cut?.fromMessage ?? first
  )
  await mkdir(directory, { recursive: true })
  // Written first: a reference saved without its cut would read live, a cut alone reads nothing.
  if (cut) {
    await writeFile(join(directory, `${id}.cut.json`), JSON.stringify(cut), {
      flag: 'wx',
      mode: 0o600
    })
  }
  await writeFile(
    join(directory, `${id}.json`),
    JSON.stringify({
      source: source.source,
      ...(guard ? { guard, uri } : {}),
      title: source.title,
      agent
    }),
    { flag: 'wx', mode: 0o600 }
  )
  return {
    uri,
    title: source.title,
    agent
  }
}

/** The reference's cut, or null for one that reads its source live. */
export async function loadConversationReferenceCut(
  id: string
): Promise<ConversationReferenceCut | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) {
    return null
  }
  try {
    const parsed = StoredConversationReferenceCut.safeParse(
      JSON.parse(await readFile(join(referenceDirectory(), `${id}.cut.json`), 'utf8'))
    )
    if (!parsed.success) {
      throw new Error('Invalid conversation snapshot.')
    }
    return parsed.data
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw new Error('The saved conversation reference could not be read.')
  }
}

export async function loadConversationReference(
  id: string
): Promise<StoredConversationReference | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) {
    return null
  }
  try {
    return StoredConversationReference.parse(
      JSON.parse(await readFile(join(referenceDirectory(), `${id}.json`), 'utf8'))
    )
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw new Error('The saved conversation reference could not be read.')
  }
}
