import { readVibeStoredHistory } from './vibe-stored-history'
import { basename, dirname, join } from 'node:path'
import { vibeObject, vibeString } from './vibe-wire-values'
import { readVibePointer, readVibeStoreJson } from './vibe-store-json'

export async function readVibeProjection(
  directory: string,
  signal?: AbortSignal
): Promise<{ projection: unknown; sessionId: string }> {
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
    // Imported public snapshots omit session_api; Vibe resolves their cwd and history on read.
    if (
      projection.session_api !== undefined ||
      projection.session_id !== sessionId ||
      vibeObject(projection.snapshot).format !== 'harness.public-session-state/v1'
    ) {
      return { projection, sessionId }
    }
  }
  const [info] = await readVibeStoredHistory(directory, sessionId, signal, true)
  const session = vibeObject(info?.session)
  if (!Array.isArray(info?.turns)) {
    throw new SyntaxError('Invalid Vibe stored session')
  }
  return {
    sessionId,
    projection: {
      session_id: sessionId,
      snapshot: { session },
      session_api: {
        agent_config: { workdir: session.cwd, completion: { model: session.model ?? undefined } },
        turn_outcomes: Object.fromEntries(info.turns.map((id) => [vibeString(id), true]))
      }
    }
  }
}

export async function readVibeStoredIdentity(path: string, signal?: AbortSignal) {
  const { projection, sessionId } = await readVibeProjection(dirname(path), signal)
  const value = vibeObject(projection)
  const session = vibeObject(vibeObject(value.snapshot).session)
  if (value.session_id !== sessionId || session.id !== sessionId) {
    throw new Error('Vibe conversation identity does not match its store')
  }
  return {
    sessionId,
    cwd: vibeString(vibeObject(vibeObject(value.session_api).agent_config).workdir)
  }
}
