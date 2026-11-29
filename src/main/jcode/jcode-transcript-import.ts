import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { MAX_LEGACY_IMPORT_RETAINED_BYTES } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'

const canonical = (path: string) => realpath(path).catch(() => resolve(path))

// jcode snapshots each session as <JCODE_HOME>/sessions/<session id>.json; the id is the stem.
export const JCODE_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  findTranscript: async ({ providerSessionId, store, workspaceCwd, strictErrors }) => {
    if (providerSessionId.includes('/') || providerSessionId.includes('\\')) {
      return null
    }
    const file = join(store, `${providerSessionId}.json`)
    try {
      // The importer refuses a snapshot above this budget, so do not read one just to inspect
      // its cwd. Returning the path lets the importer report the size error instead.
      if ((await stat(file)).size > MAX_LEGACY_IMPORT_RETAINED_BYTES) {
        return file
      }
      const raw = await readFile(file, 'utf8')
      let snapshot: unknown
      try {
        snapshot = JSON.parse(raw)
      } catch (error) {
        if (!strictErrors) {
          return null
        }
        throw new Error('The saved conversation could not be read.', { cause: error })
      }
      if (snapshot === null || typeof snapshot !== 'object' || !('working_dir' in snapshot)) {
        return file
      }
      // History lists a workspace's subfolder sessions too, so only another folder is out of scope.
      const workingDir = snapshot.working_dir
      if (typeof workingDir !== 'string' || workingDir === workspaceCwd) {
        return file
      }
      const [savedDir, workspace] = await Promise.all([
        canonical(workingDir),
        canonical(workspaceCwd)
      ])
      return isPathInsideOrEqual(workspace, savedDir) ? file : null
    } catch (error) {
      // A missing snapshot is a normal miss. A malformed or unreadable one must reach the
      // adoption caller when it asked for strict errors, not turn into "no conversation".
      if (
        strictErrors &&
        !(
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        )
      ) {
        throw error
      }
      return null
    }
  }
})
