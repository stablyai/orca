import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const aliasSchema = lazyZodSchema(() => z.looseObject({ session: z.string(), task: z.string() }))

/** The saved session behind a chat's ACP id, which `perplexity computer session` doesn't accept. */
export async function findPerplexityTask(
  env: NodeJS.ProcessEnv,
  sessionId: string
): Promise<string | undefined> {
  const home = env.PPLX_HOME?.trim() || env.HOME || homedir()
  const file = join(home, '.perplexity/computer/runtime/prod/session_aliases.jsonl')
  const lines = (await readFile(file, 'utf8'))
    .split('\n')
    .filter((line) => line.includes(sessionId))
  return lines
    .map((line) => aliasSchema.safeParse(JSON.parse(line)).data)
    .findLast((alias) => alias?.session === sessionId)?.task
}
