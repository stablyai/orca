import { readVibeStoredHistory } from './vibe-stored-history'
import { basename, dirname, join } from 'node:path'
import { vibeObject, vibeString, type VibeObject } from './vibe-wire-values'
import { readVibePointer, readVibeStoreJson } from './vibe-store-json'

export async function readVibeProjection(
  directory: string,
  signal?: AbortSignal,
  read: 'metadata' | 'projection' | 'projection-with-entries' = 'projection'
): Promise<{ projection: VibeObject; sessionId: string; entries?: VibeObject[] }> {
  const pointer = await readVibePointer(directory, signal)
  const sessionId = vibeString(pointer.session_id)
  if (
    pointer.store_format !== 'mistral.vibe.unified-session-store/v1' ||
    !sessionId ||
    basename(directory) !== sessionId
  ) {
    throw new SyntaxError('Invalid Vibe session generation')
  }
  if (pointer.layout !== 'log') {
    const generation = vibeString(pointer.generation)
    if (!/^\d{16}$/.test(generation)) {
      throw new SyntaxError('Invalid Vibe session generation')
    }
    const projection = vibeObject(
      await readVibeStoreJson(
        join(directory, 'generations', generation, 'projection-state.json'),
        64 * 1024 * 1024,
        signal
      )
    )
    if (projection.session_id !== sessionId) {
      throw new SyntaxError('Vibe projection belongs to another session')
    }
    // Imported public snapshots omit session_api; Vibe resolves their cwd and history on read.
    if (
      projection.session_api !== undefined ||
      vibeObject(projection.snapshot).format !== 'harness.public-session-state/v1'
    ) {
      return { projection, sessionId }
    }
  }
  const info = await readVibeStoredHistory(directory, sessionId, signal, read)
  const session = vibeObject(info.session)
  return {
    sessionId,
    ...(read === 'projection-with-entries' ? { entries: info.entries } : {}),
    projection: {
      session_id: sessionId,
      snapshot: { session },
      session_api: {
        agent_config: { workdir: session.cwd, completion: { model: session.model ?? undefined } },
        turn_outcomes: Object.fromEntries(info.turns.map((id) => [id, true]))
      }
    }
  }
}

export async function readVibeStoredIdentity(
  path: string,
  signal?: AbortSignal,
  withEntries = false
) {
  if (!['CURRENT', 'listing-summary.json'].includes(basename(path))) {
    throw new Error('Invalid Vibe transcript locator')
  }
  const { projection, sessionId, entries } = await readVibeProjection(
    dirname(path),
    signal,
    withEntries ? 'projection-with-entries' : 'metadata'
  )
  const value = vibeObject(projection)
  const session = vibeObject(vibeObject(value.snapshot).session)
  if (value.session_id !== sessionId || session.id !== sessionId) {
    throw new Error('Vibe conversation identity does not match its store')
  }
  return {
    sessionId,
    ...(entries ? { entries } : {}),
    cwd: vibeString(vibeObject(vibeObject(value.session_api).agent_config).workdir)
  }
}
