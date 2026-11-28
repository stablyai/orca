import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'

const canonical = (path: string) => realpath(path).catch(() => resolve(path))

// jcode snapshots each session as <JCODE_HOME>/sessions/<session id>.json; the id is the stem.
export const JCODE_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  findTranscript: async ({ providerSessionId, store, workspaceCwd }) => {
    if (providerSessionId.includes('/') || providerSessionId.includes('\\')) {
      return null
    }
    const file = join(store, `${providerSessionId}.json`)
    try {
      const snapshot: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (snapshot === null || typeof snapshot !== 'object' || !('working_dir' in snapshot)) {
        return file
      }
      // A session saved in another folder belongs to that folder's chats, not this workspace.
      const workingDir = snapshot.working_dir
      if (typeof workingDir !== 'string' || workingDir === workspaceCwd) {
        return file
      }
      return (await canonical(workingDir)) === (await canonical(workspaceCwd)) ? file : null
    } catch {
      return null
    }
  }
})
