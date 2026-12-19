import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'

/** The Run this Orca made for its chat (or workspace) moves, by id, so no other Run with that objective takes them. */
export async function chatMoveRunId(
  exists: (runId: string) => boolean,
  create: () => string,
  fileName = 'chat-move-run.json'
): Promise<string> {
  const file = join(getAppEnvironment().getPath('userData'), 'session-archive', fileName)
  const stored = await readRunId(file)
  if (stored && exists(stored)) {
    return stored
  }
  const runId = create()
  await mkdir(dirname(file), { recursive: true })
  // Two first moves at once each write their own temp file; the last rename wins.
  const temp = `${file}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify({ runId }), { mode: 0o600 })
  await rename(temp, file)
  return runId
}

async function readRunId(file: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    return parsed &&
      typeof parsed === 'object' &&
      'runId' in parsed &&
      typeof parsed.runId === 'string'
      ? parsed.runId
      : null
  } catch {
    return null
  }
}
