import { dirname, join, basename } from 'node:path'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { vibeObject } from './vibe-wire-values'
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
  cwd?: string
): Promise<string | null> {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    return null
  }
  const path = join(await vibeSessionRoot(home, cwd), sessionId, 'CURRENT')
  try {
    const pointer = vibeObject(JSON.parse(await readFile(path, 'utf8')))
    return pointer.session_id === sessionId ? path : null
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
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

export { readVibeTranscript } from './vibe-transcript-reader'
