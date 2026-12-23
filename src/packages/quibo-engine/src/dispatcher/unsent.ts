import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type Claim,
  type EngineContext,
  type RunUsage
} from '../contracts'
import { scrubDeep } from '../redaction'
import { writeOwnerOnlyFile } from '../service/env-file'
import { flagDroppedResult } from '../sync/dropped-result'
import { stripControls } from '../tickets/access'
import { moveSchema } from './position'
import { setTicketStatusWhileClaimed } from './ticket-status'

const entrySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('spend'),
    actor: z.custom<Actor>(),
    spend: z.object({
      uid: z.string(),
      ticketId: z.string(),
      machineId: z.string(),
      amount: z.number(),
      // budget.record checks it again.
      usage: z.custom<RunUsage>().optional()
    })
  }),
  z.object({
    kind: z.literal('result'),
    actor: z.custom<Actor>(),
    claim: z.custom<Claim>(),
    status: z
      .object({ status: z.enum(['done', 'needs-owner', 'waiting']), reason: z.string() })
      .optional(),
    move: moveSchema.optional(),
    comment: z.object({ id: z.string(), body: z.string() }).optional(),
    keepClaim: z.boolean()
  })
])

type Entry = z.infer<typeof entrySchema>

const directory = (context: EngineContext) =>
  z.looseObject({ unsentDir: z.string().optional() }).parse(context.config.options.dispatcher ?? {})
    .unsentDir

/** Puts a write on disk before the database sees it. Call the returned function once it has. */
export function keepUnsent(context: EngineContext, entry: Entry): () => void {
  const dir = directory(context)
  if (!dir) {
    return () => {}
  }
  const file = path.join(dir, `${entry.kind}-${randomUUID()}.json`)
  try {
    writeOwnerOnlyFile(file, JSON.stringify(scrubDeep(entry, Infinity)))
  } catch (error) {
    // A full disk must not fail a run the database can still take.
    console.error('[dispatcher] could not keep an unsent write', error)
  }
  return () => fs.rmSync(file, { force: true })
}

/** Sends what a stop or crash left behind. Must run before recovery requeues those tickets. */
export async function replayUnsent(context: EngineContext): Promise<void> {
  const dir = directory(context)
  if (!dir || !fs.existsSync(dir)) {
    return
  }
  for (const name of fs.readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const file = path.join(dir, name)
    try {
      await send(context, entrySchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))), () =>
        fs.rmSync(file, { force: true })
      )
    } catch (error) {
      console.error(`[dispatcher] could not send ${file}, kept for the next start`, error)
    }
  }
}

export async function postNotes(
  context: EngineContext,
  actor: Actor,
  ticketId: string,
  notes: { id: string; body: string },
  held: (write: () => Promise<unknown>) => Promise<unknown> = (write) => write(),
  lost: () => boolean = () => false
): Promise<void> {
  const post = () =>
    context.tickets.comment(actor, ticketId, notes.body, notes.id).catch((error: unknown) => {
      // A cloud runner cannot write to a ticket it no longer holds.
      if (!(error instanceof EngineError && error.code === 'forbidden')) {
        throw error
      }
    })
  if (!lost()) {
    await held(post)
  }
  // `held` skips writes once the claim is lost, but the notes are still kept.
  if (lost()) {
    await post()
  }
}

async function send(context: EngineContext, entry: Entry, sent: () => void): Promise<void> {
  if (entry.kind === 'spend') {
    await context.budget.record(entry.actor, entry.spend)
    sent()
    return
  }
  const { actor, claim, comment, move } = entry
  // Without an agent or a claim left, only an open ticket goes on to the step it moved to.
  const status = entry.status ?? (move && { status: 'open' as const, reason: '' })
  let lost = false
  await context.claims.renew(actor, claim).catch((error: unknown) => {
    const code = error instanceof EngineError ? error.code : undefined
    if (code === 'claim-lost') {
      lost = true
    } else if (code !== 'offline') {
      throw error
    }
  })
  if (comment) {
    // Files written by an older engine may still hold raw agent output.
    await postNotes(context, actor, claim.ticketId, {
      ...comment,
      body: stripControls(comment.body)
    })
  }
  // The status is the new holder's to set; only the notes above are still ours.
  if (lost) {
    await flagDroppedResult(context, actor, claim, status?.status ?? 'result')
    sent()
    return
  }
  if (
    status &&
    !(await setTicketStatusWhileClaimed(
      context,
      actor,
      claim,
      status.status,
      status.reason,
      undefined,
      move
    ))
  ) {
    await flagDroppedResult(context, actor, claim, status.status)
  }
  // Forgotten before the release, or a crash here would revive the claim and write again.
  sent()
  if (!entry.keepClaim) {
    await context.claims.release(actor, claim).catch(() => {})
  }
}
