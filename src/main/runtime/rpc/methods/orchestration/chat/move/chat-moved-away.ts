import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'

/** A chat this host sealed for a move: the closed copy left here, and the conversation it took. */
type MovedAway = { sessionId: string; providerSessionId: string }
/** Settled once the move opened the chat on its target; a pending one never counts as moved away. */
type MoveRecord = MovedAway & { dispatchId: string; settled: boolean }

const FILE = 'chat-moves-away.json'
let writes: Promise<unknown> = Promise.resolve()

function path(): string {
  return join(getAppEnvironment().getPath('userData'), 'session-archive', FILE)
}

async function read(): Promise<MoveRecord[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path(), 'utf8'))
    return Array.isArray(parsed)
      ? parsed.filter(
          (entry): entry is MoveRecord =>
            typeof entry?.sessionId === 'string' &&
            typeof entry?.providerSessionId === 'string' &&
            typeof entry?.dispatchId === 'string' &&
            typeof entry?.settled === 'boolean'
        )
      : []
  } catch {
    return []
  }
}

function update(change: (entries: MoveRecord[]) => MoveRecord[]): Promise<void> {
  const next = writes.then(async () => {
    const file = path()
    await mkdir(dirname(file), { recursive: true })
    await writeFile(`${file}.tmp`, JSON.stringify(change(await read())), { mode: 0o600 })
    await rename(`${file}.tmp`, file)
  })
  writes = next.catch(() => undefined)
  return next
}

/** Recorded, pending, before the chat stops: only a chat this host moved away may later be replaced here. */
export function markChatMovedAway(entry: MovedAway & { dispatchId: string }): Promise<void> {
  return update((entries) => [
    ...entries.filter((known) => known.sessionId !== entry.sessionId),
    { ...entry, settled: false }
  ])
}

/**
 * The move's outcome: opened on its target settles the record; failed drops it. Returns the chat
 * the move had stopped here, if it was a native chat.
 */
export async function settleChatMovedAway(
  dispatchId: string,
  moved: boolean
): Promise<string | null> {
  let sessionId: string | null = null
  await update((entries) =>
    entries.flatMap((known) => {
      if (known.dispatchId !== dispatchId || known.settled) {
        return [known]
      }
      sessionId = known.sessionId
      return moved ? [{ ...known, settled: true }] : []
    })
  )
  return sessionId
}

export async function wasChatMovedAway(entry: MovedAway): Promise<boolean> {
  return (await read()).some(
    (known) =>
      known.settled &&
      known.sessionId === entry.sessionId &&
      known.providerSessionId === entry.providerSessionId
  )
}

export function clearChatMovedAway(sessionId: string): Promise<void> {
  return update((entries) => entries.filter((known) => known.sessionId !== sessionId))
}
