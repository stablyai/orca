import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { isDshSessionLogPath, selectDshCanonicalGenerationFiles } from '#shared/dsh-session-log'

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** Mirrors DSH's `projectKey(cwd)` bucket directory encoder so lookup hits one directory directly. */
export function dshEncodedCwdBucket(cwd: string): string | null {
  if (!cwd) {
    return null
  }
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) {
        readable += '-'
      }
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  const slug = readable.replace(/^-+/, '') || 'root'
  return `--${slug.slice(0, 251)}--`
}

async function canonicalDshLogInDir(sessionDir: string): Promise<string | null> {
  let entries
  try {
    entries = await readdir(sessionDir, { withFileTypes: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  const candidates: { path: string; mtimeMs: number }[] = []
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) {
      continue
    }
    const filePath = join(sessionDir, entry.name)
    if (!isDshSessionLogPath(filePath)) {
      continue
    }
    const fileStat = await stat(filePath).catch(() => null)
    if (fileStat?.isFile()) {
      candidates.push({ path: filePath, mtimeMs: fileStat.mtimeMs })
    }
  }
  return selectDshCanonicalGenerationFiles(candidates)[0]?.path ?? null
}

/** Finds DSH's canonical `session(.vN)?.jsonl(.zstd)?` log under `<dshHome>/sessions`. */
export async function findDshCanonicalSessionLog(input: {
  providerSessionId: string
  store: string
  workspaceCwd?: string
}): Promise<string | null> {
  const { providerSessionId, store, workspaceCwd } = input
  if (!SESSION_ID.test(providerSessionId)) {
    return null
  }
  const directBucket = workspaceCwd ? dshEncodedCwdBucket(workspaceCwd) : null
  if (directBucket) {
    const directMatch = await canonicalDshLogInDir(join(store, directBucket, providerSessionId))
    if (directMatch) {
      return directMatch
    }
  }
  let cwdDirs
  try {
    cwdDirs = await readdir(store, { withFileTypes: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
  for (const dir of cwdDirs) {
    if (!dir.isDirectory() || dir.name === directBucket) {
      continue
    }
    const match = await canonicalDshLogInDir(join(store, dir.name, providerSessionId))
    if (match) {
      return match
    }
  }
  return null
}

/** DSH persists `<dshHome>/sessions/<encoded-cwd>/<session-id>/session(.vN)?.jsonl(.zstd)?`. */
export const DSH_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [
    ...new Set([selectedAccountHomePath, join(homedir(), '.dsh')])
  ],
  findTranscript: ({ providerSessionId, store, workspaceCwd }) =>
    findDshCanonicalSessionLog({ providerSessionId, store, workspaceCwd })
})
