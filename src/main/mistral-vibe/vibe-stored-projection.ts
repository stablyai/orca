import { readVibeStoredHistory } from './vibe-stored-history'
import { basename, dirname, join } from 'node:path'
import { openTranscriptReadStream } from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { vibeObject, vibeString } from './vibe-wire-values'
import { isVibeSourceFileError } from './vibe-stored-session-error'

async function readStoreJson(path: string, limit: number, signal?: AbortSignal): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for await (const chunk of openTranscriptReadStream(path, {}, 'scan', signal)) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      bytes += data.length
      if (bytes > limit) {
        throw new SyntaxError('Vibe session metadata exceeds the read limit')
      }
      chunks.push(data)
    }
  } catch (error) {
    if (isVibeSourceFileError(error)) {
      // A stream read can omit the path after a successful open.
      error.path ??= path
    }
    throw error
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function readVibePointer(directory: string, signal?: AbortSignal) {
  return vibeObject(await readStoreJson(join(directory, 'CURRENT'), 64 * 1024, signal))
}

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
  if (pointer.layout === 'log') {
    const [info] = await readVibeStoredHistory(directory, sessionId, signal, true)
    const session = vibeObject(info?.session)
    if (!Array.isArray(info?.turns)) {
      throw new SyntaxError('Invalid Vibe log session')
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
  const generation = vibeString(pointer.generation)
  if (!/^\d{16}$/.test(generation)) {
    throw new SyntaxError('Invalid Vibe session generation')
  }
  const projection = await readStoreJson(
    join(directory, 'generations', generation, 'projection-state.json'),
    64 * 1024 * 1024,
    signal
  )
  return { projection, sessionId }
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
