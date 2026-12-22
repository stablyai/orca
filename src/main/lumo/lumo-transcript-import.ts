import { createReadStream } from 'node:fs'
import { readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { LUMO_SESSION_ID } from '../../shared/agent-launch/startup/agent-resume-argv'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import { parseJsonObject } from '../ai-vault/parsing/session-json-object'
import { MAX_SESSION_TRANSCRIPT_RECORD_BYTES } from '../ai-vault/transcripts/session-transcript-record-budget'
import { isDescendantOrEqualAsync } from '../filesystem/local-file-io/filesystem-path-containment'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { needsWslHostResolution } from '../native-chat/transcript-discovery/host-readable-transcript-path'
import { splitTranscriptStreamLines } from '../native-chat/transcript-streaming/transcript-stream-lines'
import { lumoSessionHeader } from './lumo-session-transcript'

async function sessionEntries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if (isMissingTranscriptPathError(error)) {
      return []
    }
    throw error
  }
}

async function matchesSession(path: string, sessionId: string): Promise<boolean> {
  const stream = createReadStream(path)
  for await (const { line } of splitTranscriptStreamLines(
    stream,
    MAX_SESSION_TRANSCRIPT_RECORD_BYTES
  )) {
    return lumoSessionHeader(parseJsonObject(line))?.sessionId === sessionId
  }
  return false
}

export const LUMO_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => [selectedAccountHomePath],
  findTranscript: async ({ providerSessionId, store, workspaceCwd }) => {
    if (
      !LUMO_SESSION_ID.test(providerSessionId) ||
      !isAbsolute(store) ||
      isWslUncPath(store) ||
      needsWslHostResolution(store)
    ) {
      return null
    }
    const suffix = `_${providerSessionId.slice(0, 8)}.jsonl`
    const workspace = workspaceCwd.replace(/[^A-Za-z0-9._]/gu, '-').replace(/^-+/, '')
    const folders = (await sessionEntries(store)).filter((entry) => entry.isDirectory())
    const rank = (name: string) =>
      name === workspace ? 0 : name.startsWith(`${workspace}-`) ? 1 : 2
    folders.sort((left, right) => rank(left.name) - rank(right.name))
    for (const folder of folders) {
      const directory = join(store, folder.name)
      for (const entry of await sessionEntries(directory)) {
        if (entry.isFile() && entry.name.endsWith(suffix)) {
          const [root, file] = await Promise.all([
            realpath(store),
            realpath(join(directory, entry.name))
          ])
          if (
            (await isDescendantOrEqualAsync(file, root)) &&
            (await matchesSession(file, providerSessionId))
          ) {
            return file
          }
        }
      }
    }
    return null
  }
})
