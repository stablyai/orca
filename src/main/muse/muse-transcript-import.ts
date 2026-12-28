// Transcript importer for Muse Code sessions (`<XDG_DATA_HOME>/muse/sessions/YYYY/MM/DD/<uuid>/session.jsonl`).

import { join } from 'node:path'
import {
  isMuseSessionRelativePath,
  museIdCreatedAt
} from '#shared/agent-hook-listener/providers/muse/muse-session-log'
import { directoryTranscriptImport } from '../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { findHostSessionFile } from '../native-chat/transcript-discovery/session-file-host-lookup'
import { isTranscriptFile } from '../native-chat/transcript-discovery/transcript-file-presence'
import { resolveMuseAccountDir } from './msp/msp-launch'
import { managedMuseAccountDataDirs } from './muse-managed-account-env'

const DAY_MS = 24 * 60 * 60 * 1000
const SESSION_ID_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

function dateShardParts(date: Date, utc: boolean): [string, string, string] {
  const year = utc ? date.getUTCFullYear() : date.getFullYear()
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1
  const day = utc ? date.getUTCDate() : date.getDate()
  return [String(year), String(month).padStart(2, '0'), String(day).padStart(2, '0')]
}

async function probeMuseUuidShard(store: string, sessionId: string): Promise<string | null> {
  const startedAt = museIdCreatedAt(sessionId)
  if (startedAt === undefined) {
    return null
  }
  const candidates = new Set<string>()
  // Date shards use Muse's local time zone, which can differ across relays or TZ overrides.
  for (const offset of [0, -DAY_MS, DAY_MS]) {
    const date = new Date(startedAt + offset)
    for (const utc of [false, true]) {
      candidates.add(join(store, ...dateShardParts(date, utc), sessionId, 'session.jsonl'))
    }
  }
  for (const candidate of candidates) {
    if (await isTranscriptFile(candidate)) {
      return candidate
    }
  }
  return null
}

export const MUSE_TRANSCRIPT_IMPORT = directoryTranscriptImport({
  conversationStore: ({ accountHomePath }) => join(accountHomePath, 'muse', 'sessions'),
  accountHomeCandidates: ({ selectedAccountHomePath }) => {
    const defaultDir = resolveMuseAccountDir(process.env)
    return [...new Set([selectedAccountHomePath, ...managedMuseAccountDataDirs(), defaultDir])]
  },
  admitsRelativePath: isMuseSessionRelativePath,
  findTranscript: async ({ providerSessionId, store, strictErrors }) => {
    if (!SESSION_ID_SEGMENT.test(providerSessionId)) {
      return null
    }
    const fastHit = await probeMuseUuidShard(store, providerSessionId)
    if (fastHit) {
      return fastHit
    }
    return findHostSessionFile('muse', store, providerSessionId, { strictErrors })
  }
})
