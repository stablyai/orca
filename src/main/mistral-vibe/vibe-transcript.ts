import { isVibeSourceFileError } from './vibe-stored-session-error'
import { TranscriptCandidateReadError } from '../native-chat/transcript-discovery/readable-transcript-candidate'
import { dirname, join, basename } from 'node:path'
import { homedir } from 'node:os'
import { vibeSessionRoot } from './vibe-session-paths'
import { getManagedDataAccountService } from '../managed-data-accounts/service'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { admitTranscriptPath } from '../native-chat/transcript-discovery/transcript-path-admission'

export function vibeHistoryHomes(): string[] {
  let managed: string[] = []
  try {
    managed = getManagedDataAccountService()
      .transcriptEnvironments('mistral-vibe')
      .flatMap((env) => (env.VIBE_HOME ? [env.VIBE_HOME] : []))
  } catch {
    /* Account service is unavailable in scanner workers. */
  }
  return [...new Set([process.env.VIBE_HOME || join(homedir(), '.vibe'), ...managed])]
}

export async function findVibeTranscript(
  home: string,
  sessionId: string,
  cwd?: string,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    return null
  }
  const { readVibeStoredIdentity, isUnreadableVibeStore } = await import('./vibe-stored-projection')
  let directory: string | undefined
  try {
    directory = join(await vibeSessionRoot(home, cwd), sessionId)
    const path = join(directory, 'CURRENT')
    await readVibeStoredIdentity(path, signal)
    signal?.throwIfAborted()
    return path
  } catch (error) {
    if (!isUnreadableVibeStore(error, directory ?? home)) {
      throw error
    }
    signal?.throwIfAborted()
    if (
      directory &&
      isVibeSourceFileError(error) &&
      error.code === 'ENOENT' &&
      (error.path === directory || error.path === join(directory, 'CURRENT'))
    ) {
      return null
    }
    throw new TranscriptCandidateReadError(error.message, { cause: error })
  }
}

export const VIBE_TRANSCRIPT_IMPORT = {
  ...directoryTranscriptImport({
    conversationStore: ({ accountHomePath }) => accountHomePath,
    accountHomeCandidates: ({ selectedAccountHomePath }) => [
      selectedAccountHomePath,
      ...vibeHistoryHomes()
    ],
    findTranscript: ({ store, providerSessionId, workspaceCwd }) =>
      findVibeTranscript(store, providerSessionId, workspaceCwd)
  }),
  readableContext: { kind: 'container' as const },
  admitTranscriptPath: async ({
    store,
    transcriptPath,
    workspaceCwd
  }: {
    store: string
    transcriptPath: string
    workspaceCwd?: string
  }) => {
    if (!['CURRENT', 'listing-summary.json'].includes(basename(transcriptPath))) {
      return null
    }
    return (
      (
        await admitTranscriptPath(
          await vibeSessionRoot(store, workspaceCwd),
          join(dirname(transcriptPath), 'CURRENT')
        )
      )?.path ?? null
    )
  }
}
