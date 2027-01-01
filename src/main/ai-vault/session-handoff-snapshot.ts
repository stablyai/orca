import { join, resolve } from 'node:path'
import { captureForHost } from './scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import {
  buildOpenCodeSqliteCandidatePath,
  splitOpenCodeSqliteCandidate
} from '../../shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import {
  AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS,
  isAiVaultDatabaseAgent,
  isHostPreparedAiVaultHandoff,
  type AiVaultSessionHandoffArgs,
  type AiVaultSessionHandoffResult
} from '../../shared/ai-vault/contracts/ai-vault-session-handoff'
import type { AiVaultAgent } from '../../shared/ai-vault/contracts/ai-vault-types'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { formatWorkerTranscriptMessage } from '../../shared/native-chat/transcript/worker-transcript-text'
import { isWslUncPath, toLinuxPath } from '../../shared/file-access/wsl-paths'
import { readOpenCodeNativeChatTranscriptFull } from '../native-chat/transcript-history/opencode/transcript-opencode'
import {
  SNAPSHOT_FOLDER_MAX_BYTES,
  writeAgentSessionContextSnapshot
} from '../native-chat/conversation-context/agent-session-context-snapshots'
import { wakeNativeChatTranscriptDistro } from '../native-chat/transcript-discovery/native-chat-open-wake'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { isBuiltInAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { wslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'
import { wslHomeUnlessStopped } from '../wsl/discovery/wsl-home-unless-stopped'
import {
  configuredAdditionalCodexHomePaths,
  getAiVaultWslScanHomeDirs
} from './discovery/ai-vault-scan-roots'
import { isDiscoverableSessionFile } from './discovery/session-file-discovery'
import { AI_VAULT_AGENT_SOURCES } from './discovery/session-scanner-agent-sources'
import { openCodeWslPath } from './scanners/opencode/reader-transport/session-scanner-opencode-wsl-client'
import { configureOpenCodeTranscriptWslReaders } from '../native-chat/transcript-history/opencode/transcript-opencode-database'
import {
  openTranscriptReadStream,
  wslGatedAccess,
  wslGatedReadFile
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../native-chat/transcript-streaming/transcript-zstd-decompression'
import { asRecord } from './parsing/session-record-fields'
import { kimiPrimaryAgentWirePath } from './scanners/kimi/session-scanner-kimi-paths'

type DatabaseRow = { dbPath: string; sessionId: string }

async function readOpenCodeHandoffText(
  row: DatabaseRow,
  agent: 'opencode' | 'opencode2' | 'zcode',
  signal: AbortSignal
): Promise<string> {
  const read = await readOpenCodeNativeChatTranscriptFull(
    row.sessionId,
    { resolveDbPath: async () => row.dbPath },
    signal,
    agent === 'zcode' ? 'zcode' : undefined
  )
  return 'error' in read
    ? ''
    : read.messages.flatMap((message) => formatWorkerTranscriptMessage(message) ?? []).join('\n\n')
}

async function readCapturedSqliteHandoffText(
  row: DatabaseRow,
  agent: 'hermes' | 'devin',
  signal: AbortSignal
): Promise<string> {
  const { messages, incomplete } = await captureForHost({
    ...row,
    agent,
    platform: process.platform,
    signal,
    // The new agent needs what others said in the room, which search leaves out.
    keepOrcaContext: true
  })
  if (incomplete) {
    return ''
  }
  return messages.map((message) => `[${message.role}] ${message.text}`).join('\n\n')
}

/** A paired client may send any path; only a file this host's history could list is opened. */
async function historySessionPath(
  agent: AiVaultAgent,
  filePath: string,
  distro: string | null
): Promise<string> {
  const path = resolve(filePath)
  const source = AI_VAULT_AGENT_SOURCES[agent]
  const wslHome = distro ? await wslHomeUnlessStopped(distro) : null
  const options = {
    additionalCodexSessionsDirs: configuredAdditionalCodexHomePaths().map((home) =>
      join(home, 'sessions')
    ),
    includeArchivedCodex: true
  }
  const roots = source?.rootDirs(options, wslHome ? [wslHome] : [])
  const root = roots?.find((dir) => dir.trim() && isPathInsideOrEqual(resolve(dir), path))
  if (!source || !root || !isDiscoverableSessionFile(source, resolve(root), path, options)) {
    throw new Error('Path is not a session of this agent')
  }
  return path
}

async function findKimiTranscript(statePath: string, signal: AbortSignal): Promise<string> {
  const state: unknown = JSON.parse(await wslGatedReadFile(statePath, 'utf-8', 'exact', signal))
  const path = kimiPrimaryAgentWirePath(statePath, asRecord(state))
  await wslGatedAccess(path, 'exact', signal)
  return path
}

/** Streamed, so a huge log keeps memory flat; capped, so a tiny archive cannot fill the disk. */
async function* unpackTranscript(path: string, signal: AbortSignal): AsyncGenerator<string> {
  const archive = openTranscriptReadStream(path, {}, 'exact', signal)
  // A session still being written, or cut off by a crash, ends in an unfinished frame.
  const log = zstdTranscriptStream(archive, SNAPSHOT_FOLDER_MAX_BYTES, { allowTornEnd: true })
  let empty = true
  for await (const text of log.setEncoding('utf-8')) {
    empty &&= !text.trim()
    yield text
  }
  if (empty) {
    throw new Error('Session log holds no text')
  }
}

async function prepareTranscriptFile(
  args: Pick<AiVaultSessionHandoffArgs, 'agent' | 'filePath'>
): Promise<AiVaultSessionHandoffResult> {
  try {
    const distro = wslDistroForPath(args.filePath)
    await wakeNativeChatTranscriptDistro(distro)
    const filePath = await historySessionPath(args.agent, args.filePath, distro)
    const signal = AbortSignal.timeout(AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS)
    const path = isZstdTranscriptPath(filePath)
      ? await writeAgentSessionContextSnapshot(
          getProfileUserDataPath(),
          `ai-vault:${filePath}`,
          unpackTranscript(filePath, signal)
        )
      : await findKimiTranscript(filePath, signal)
    return { transcriptPath: isWslUncPath(filePath) ? toLinuxPath(path) : path }
  } catch (error) {
    console.warn('[ai-vault] could not prepare the session for hand-off', error)
    return {}
  }
}

/** Names a file on this host holding one conversation a row's own path does not: a database's in
 *  its own snapshot, so the new agent never gets a path to the account-wide database. */
export async function writeAiVaultSessionHandoffSnapshot(
  args: Pick<AiVaultSessionHandoffArgs, 'agent' | 'filePath' | 'sessionId'>
): Promise<AiVaultSessionHandoffResult> {
  const builtIn = isBuiltInAiVaultAgent(args.agent) ? args.agent : null
  const dbAgent =
    builtIn === 'opencode' ||
    builtIn === 'opencode2' ||
    builtIn === 'zcode' ||
    builtIn === 'hermes' ||
    builtIn === 'devin'
      ? builtIn
      : null
  if (!dbAgent || (!isAiVaultDatabaseAgent(dbAgent) && dbAgent !== 'devin')) {
    return isHostPreparedAiVaultHandoff(args) ? prepareTranscriptFile(args) : {}
  }
  // Rows carry `<db>#<session id>` or the bare database plus sessionId; both must name a database file.
  const candidate =
    splitOpenCodeSqliteCandidate(args.filePath, dbAgent) || !args.sessionId
      ? args.filePath
      : buildOpenCodeSqliteCandidatePath(args.filePath, args.sessionId)
  const row = splitOpenCodeSqliteCandidate(candidate, dbAgent)
  if (!row) {
    return {}
  }
  try {
    // Hand-off is a user act: start a stopped distro before the gated database read.
    await wakeNativeChatTranscriptDistro(wslDistroForPath(row.dbPath))
    // No one waits past the caller's budget, so stop reading then too.
    const signal = AbortSignal.timeout(AI_VAULT_SESSION_HANDOFF_TIMEOUT_MS)
    if (openCodeWslPath(row.dbPath)) {
      // This process reads WSL databases through per-distro readers; keep every known distro's.
      const homes = (await getAiVaultWslScanHomeDirs()).slice(0, 32)
      await configureOpenCodeTranscriptWslReaders([...homes, row.dbPath], signal)
    }
    const text =
      dbAgent === 'hermes' || dbAgent === 'devin'
        ? await readCapturedSqliteHandoffText(row, dbAgent, signal)
        : await readOpenCodeHandoffText(row, dbAgent, signal)
    if (!text.trim()) {
      return {}
    }
    const path = await writeAgentSessionContextSnapshot(
      getProfileUserDataPath(),
      `ai-vault:${candidate}`,
      text
    )
    // A WSL row hands off to a WSL workspace, which reads the Windows temp file through /mnt.
    return { transcriptPath: isWslUncPath(row.dbPath) ? toLinuxPath(path) : path }
  } catch (error) {
    console.warn('[ai-vault] could not save the session for hand-off', error)
    return {}
  }
}
