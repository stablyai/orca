import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { readJsonObjectIfExists } from '../ai-vault/discovery/session-json-file'
import {
  kimiPrimaryAgentWirePath,
  readKimiWorkDirBySessionId
} from '../ai-vault/scanners/kimi/session-scanner-kimi-paths'

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

/** Kimi's name for the folder holding a work directory's sessions: `wd_<slug>_<path hash>`. */
function kimiWorkspaceFolder(workDir: string): string {
  const normalized = workDir.replaceAll('\\', '/').replace(/\/+$/, '')
  const trimmed = (value: string) => value.replace(/^-+|-+$/g, '')
  const slug = trimmed(
    trimmed(
      (normalized.split('/').pop() ?? normalized).toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    ).slice(0, 40)
  )
  const name = slug === '' || slug === '.' || slug === '..' ? 'workspace' : slug
  return `wd_${name}_${createHash('sha256').update(normalized).digest('hex').slice(0, 12)}`
}

async function wirePathForSessionState(statePath: string): Promise<string | null> {
  if (!(await isTranscriptFile(statePath))) {
    return null
  }
  const wire = kimiPrimaryAgentWirePath(statePath, await readJsonObjectIfExists(statePath))
  return (await isTranscriptFile(wire)) ? wire : null
}

/** Kimi saves each session under `sessions/<workspace folder>/<session id>`; chats and terminals
 *  share it, and the primary agent's `wire.jsonl` holds the conversation. */
export const KIMI_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  // Probe the indexed wd_* folder first, then scan workspace folders (including Kimi Web wm_*).
  findTranscript: async ({ providerSessionId, store }) => {
    if (!SESSION_ID.test(providerSessionId)) {
      return null
    }
    const workDirs = await readKimiWorkDirBySessionId(join(dirname(store), 'session_index.jsonl'))
    const workDir = workDirs.get(providerSessionId)
    const expectedFolder = workDir ? kimiWorkspaceFolder(workDir) : null
    if (expectedFolder) {
      const direct = await wirePathForSessionState(
        join(store, expectedFolder, providerSessionId, 'state.json')
      )
      if (direct) {
        return direct
      }
    }
    let folders
    try {
      folders = await readdir(store, { withFileTypes: true })
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
    for (const folder of folders) {
      if (!folder.isDirectory() || folder.name === expectedFolder) {
        continue
      }
      const wire = await wirePathForSessionState(
        join(store, folder.name, providerSessionId, 'state.json')
      )
      if (wire) {
        return wire
      }
    }
    return null
  }
})
