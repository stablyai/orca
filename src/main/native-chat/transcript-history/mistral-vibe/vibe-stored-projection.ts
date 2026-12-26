import { isPathInsideOrEqual } from '../../../../shared/file-access/cross-platform-path'
import { VibeStoredSessionError, isVibeSourceFileError } from './vibe-stored-session-error'
import { basename, dirname, join, resolve } from 'node:path'
import { vibeObject, vibeString, type VibeObject } from './vibe-wire-values'
import { checkVibeStoreDirectory, readVibePointer, readVibeStoreJson } from './vibe-store-json'
import { isVibeLegacyMetaPath, VIBE_LEGACY_CHAT_REFUSAL } from './vibe-legacy-session'

export async function readVibeProjection(
  directory: string,
  signal?: AbortSignal,
  read: 'metadata' | 'projection' | 'projection-with-entries' = 'projection',
  beforeHistoryRead?: () => Promise<void>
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
    const generations = join(directory, 'generations')
    await checkVibeStoreDirectory(generations, signal)
    const selected = join(generations, generation)
    await checkVibeStoreDirectory(selected, signal)
    const projection = vibeObject(
      await readVibeStoreJson(join(selected, 'projection-state.json'), 64 * 1024 * 1024, signal)
    )
    const snapshot = vibeObject(projection.snapshot)
    if (projection.session_id !== sessionId || vibeObject(snapshot.session).id !== sessionId) {
      throw new SyntaxError('Vibe projection belongs to another session')
    }
    // Imported public snapshots omit session_api; Vibe resolves their cwd and history on read.
    if (
      projection.session_api !== undefined ||
      snapshot.format !== 'harness.public-session-state/v1'
    ) {
      return { projection, sessionId }
    }
  }
  const { readVibeStoredHistory } = await import('./vibe-stored-history')
  await beforeHistoryRead?.()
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
  if (isVibeLegacyMetaPath(path)) {
    throw new Error(VIBE_LEGACY_CHAT_REFUSAL)
  }
  if (!['CURRENT', 'listing-summary.json'].includes(basename(path))) {
    throw new Error('Invalid Vibe transcript locator')
  }
  const { projection, sessionId, entries } = await readVibeProjection(
    dirname(path),
    signal,
    withEntries ? 'projection-with-entries' : 'metadata'
  )
  return {
    sessionId,
    ...(entries ? { entries } : {}),
    cwd: vibeString(vibeObject(vibeObject(projection.session_api).agent_config).workdir)
  }
}

export function isUnreadableVibeStore(error: unknown, directory: string): error is Error {
  if (error instanceof SyntaxError || error instanceof VibeStoredSessionError) {
    return true
  }
  // Scratch and child-process failures belong to the reader, even if they share a source errno.
  return (
    isVibeSourceFileError(error) &&
    typeof error.path === 'string' &&
    !('dest' in error) &&
    isPathInsideOrEqual(resolve(directory), resolve(error.path))
  )
}
