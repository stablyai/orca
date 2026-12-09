import { dirname, join } from 'node:path'
import { wslGatedReadFile } from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { vibeObject, vibeString } from './vibe-wire-values'

export async function readVibeProjection(
  directory: string,
  signal?: AbortSignal
): Promise<{ projection: unknown; sessionId: string }> {
  const pointer = vibeObject(
    JSON.parse(await wslGatedReadFile(join(directory, 'CURRENT'), 'utf8', 'scan', signal))
  )
  const generation = vibeString(pointer.generation)
  const sessionId = vibeString(pointer.session_id)
  if (
    pointer.store_format !== 'mistral.vibe.unified-session-store/v1' ||
    !/^\d{16}$/.test(generation) ||
    !sessionId
  ) {
    throw new SyntaxError('Invalid Vibe session generation')
  }
  const projection: unknown = JSON.parse(
    await wslGatedReadFile(
      join(directory, 'generations', generation, 'projection-state.json'),
      'utf8',
      'scan',
      signal
    )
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
