import { randomUUID } from 'node:crypto'
import { readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { z } from 'zod'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { AgentCliAutoRunParams } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const row = lazyZodSchema(() =>
  AgentCliAutoRunParams.extend({
    outcome: z.enum(['pending', 'failed', 'succeeded', 'deferred', 'manual', 'interrupted']),
    previousVersion: AgentCliAutoRunParams.shape.targetVersion.optional(),
    failure: z.enum(['verification', 'install']).optional(),
    retryable: z.boolean(),
    pendingRetry: z.boolean(),
    retryUsed: z.boolean()
  }).strip()
)
export const history = lazyZodSchema(() =>
  z.object({ token: z.string().max(128), receipts: z.array(row).max(128) })
)
const record = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    aliases: z.array(z.string()),
    token: z.string().optional(),
    seen: z.array(z.string()).max(128),
    rows: z.array(row),
    retry: AgentCliAutoRunParams.optional(),
    denied: z.string().optional()
  })
)
export type Machine = z.infer<typeof record>
const stateSchema = lazyZodSchema(() => z.object({ muted: z.boolean(), machines: z.array(record) }))

export type InboxState = z.infer<typeof stateSchema>
export async function readInbox(path: string): Promise<InboxState> {
  try {
    return stateSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return { muted: false, machines: [] }
  }
}
export async function writeInbox(path: string, state: InboxState, current: () => boolean) {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true })
    if (!current()) {
      throw new Error('CLI host changed')
    }
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}
