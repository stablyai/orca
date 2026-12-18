import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { readJsonObjectIfExists } from '../ai-vault/discovery/session-json-file'
import {
  kimiPrimaryAgentWirePath,
  readKimiSessionIndex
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

/** The store folder a recorded `sessionDir` names. Like Kimi's own `sessionBucketOf`, only the
 *  last two segments count, so a symlinked or WSL-translated store prefix still matches and the
 *  result can never leave the store. */
function recordedSessionFolder(sessionDir: string, sessionId: string): string | null {
  const [folder, id] = sessionDir
    .split(/[\\/]+/)
    .filter(Boolean)
    .slice(-2)
  return id === sessionId && folder && folder !== '.' && folder !== '..' ? folder : null
}

/** Kimi saves each session under `sessions/<workspace folder>/<session id>`; chats and terminals
 *  share it, and the primary agent's `wire.jsonl` holds the conversation. */
export const KIMI_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  // The chat's own home, then the one Session History lists Kimi's conversations from.
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    ...new Set([
      selectedAccountHomePath,
      resolveAbsoluteDirOverride(process.env.KIMI_CODE_HOME, join(homedir(), '.kimi-code'))
    ])
  ],
  // Prefer the recorded session folder (Kimi Web's `wm_…`), then the derived `wd_` folder.
  findTranscript: async ({ providerSessionId, store }) => {
    if (!SESSION_ID.test(providerSessionId)) {
      return null
    }
    const entries = await readKimiSessionIndex(join(dirname(store), 'session_index.jsonl'))
    const entry = entries.get(providerSessionId)
    if (!entry) {
      return null
    }

    const statePaths: string[] = []
    const recordedFolder = entry.sessionDir
      ? recordedSessionFolder(entry.sessionDir, providerSessionId)
      : null
    if (recordedFolder) {
      statePaths.push(join(store, recordedFolder, providerSessionId, 'state.json'))
    }
    // Kimi's own resume maps the index's work directory to its folder the same way.
    statePaths.push(
      join(store, kimiWorkspaceFolder(entry.workDir), providerSessionId, 'state.json')
    )

    for (const statePath of statePaths) {
      if (!(await isTranscriptFile(statePath))) {
        continue
      }
      const wire = kimiPrimaryAgentWirePath(statePath, await readJsonObjectIfExists(statePath))
      if (await isTranscriptFile(wire)) {
        return wire
      }
    }
    return null
  }
})
