import { createReadStream } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  agentSessionRefusalError,
  isAgentSessionRefusalError
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { sessionIdFromFileName } from '../../../ai-vault/parsing/session-scanner-accumulator'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'

import { extractCopilotSessionRecordIdentity } from '../../../copilot/copilot-session-identity'
import { readKimiWireSessionWorkDir } from '../../../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { parseHermesSqliteSessionViaWorker } from '../../../ai-vault/scanners/hermes/session-scanner-hermes-worker'
import { readOpenCodeTranscriptSignalViaWorker } from '../../../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-spawn'
import { admitTranscriptPath } from '../../transcript-discovery/transcript-path-admission'
import { adoptedSourceFolder } from './adopted-source-folder'
import {
  encodeClaudeProjectPaths,
  isClaudeProjectOwnBucketName
} from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { grokEncodedCwdDirName } from '../../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { unwrapMuseLogRecords } from '#shared/agent-hook-listener/providers/muse/muse-session-log'
import { resolveNativeChatTranscriptAgent } from '../../../../shared/native-chat/native-chat-agent-support'
import { museSessionIdFromFilePath } from '../../../ai-vault/scanners/muse/session-scanner-muse-paths'
import { decodeTranscriptStream } from '../../transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../transcript-streaming/transcript-zstd-decompression'

export type AdoptedTranscriptSource = {
  providerSessionId: string
  workspaceCwd: string
  /** Host-selected account store, never supplied by a wire caller or persisted. */
  conversationStore?: string
}

type AdoptedSourceIdentity = { sessionId: string | null; cwd: string | null }

export async function assertAdoptedSourceIdentity(
  source: AdoptedTranscriptSource,
  actual: AdoptedSourceIdentity,
  requireCwd = true,
  signal?: AbortSignal,
  agent?: AgentType
): Promise<void> {
  if (actual.sessionId !== source.providerSessionId) {
    throw new Error('The saved conversation does not match the requested provider identity.')
  }
  if (!requireCwd) {
    return
  }
  if (!actual.cwd) {
    throw new Error('This conversation belongs to another directory.')
  }
  // Create resolves a sub-folder conversation's source to that folder, so the import matches exactly.
  if (
    (await adoptedSourceFolder(source.workspaceCwd, actual.cwd, signal, agent)) !==
    source.workspaceCwd
  ) {
    throw otherFolderRefusal()
  }
}

function otherFolderRefusal() {
  return agentSessionRefusalError(
    'agent_session_identity_required',
    { reason: 'transcriptUnreadable', otherFolder: true },
    'This conversation belongs to another directory.'
  )
}

// Observe metadata from the same lines imported into the journal.
export function adoptedTranscriptSourceObserver(input: {
  agent: AgentType
  filePath: string
  source: AdoptedTranscriptSource
  maxSourceBytes: number
  signal?: AbortSignal
}) {
  let sessionId: string | null =
    input.agent === 'claude' || input.agent === 'codex' || input.agent === 'qoder-cn'
      ? sessionIdFromFileName(input.filePath)
      : input.agent === 'muse'
        ? museSessionIdFromFilePath(input.filePath)
        : null
  let cwd: string | null = null
  let sawCodexMetadata = false
  let museSessionMismatch = false
  /** The conversation's recorded identity, read after every line is observed. */
  const identity = async (): Promise<AdoptedSourceIdentity> => {
    if (museSessionMismatch) {
      sessionId = null
    }
    if (input.agent === 'grok') {
      const summaryPath = join(dirname(input.filePath), 'summary.json')
      if (!(await admitTranscriptPath(dirname(input.filePath), summaryPath))) {
        throw new Error('The conversation summary is outside its storage directory.')
      }
      const { buffer } = await readNodeFileWithinLimit(summaryPath, input.maxSourceBytes, {
        regularFileOnly: true
      })
      const summary = asRecord(asRecord(JSON.parse(buffer.toString('utf8')))?.info)
      sessionId = extractString(summary?.id) ?? sessionIdFromFileName(dirname(input.filePath))
      cwd = extractString(summary?.cwd)
    }
    if (
      ((input.agent === 'pi' || input.agent === 'droid') &&
        sessionIdFromFileName(input.filePath) !== sessionId) ||
      (input.agent === 'copilot' && basename(dirname(input.filePath)) !== sessionId)
    ) {
      throw new Error('The saved conversation header does not match its file identity.')
    }
    // Moved or copied chats keep their old cwd; Claude and Grok resume from the cwd's bucket regardless.
    if (isWorkspaceCwdBucket(input.agent, input.filePath, input.source.workspaceCwd)) {
      cwd = input.source.workspaceCwd
    }
    return { sessionId, cwd }
  }
  function observeRecord(record: Record<string, unknown> | null): boolean {
    if (!record) {
      return cwd !== null
    }
    if (input.agent === 'claude' || input.agent === 'qoder-cn') {
      sessionId = extractString(record.sessionId) ?? sessionId
      cwd ??= extractString(record.cwd)
      if (
        input.agent === 'qoder-cn' &&
        record.type === 'workspace-directories' &&
        Array.isArray(record.directories)
      ) {
        cwd ??= extractString(record.directories[0])
      }
    } else if (input.agent === 'codex' && record.type === 'session_meta' && !sawCodexMetadata) {
      sawCodexMetadata = true
      const payload = asRecord(record.payload)
      sessionId = extractString(payload?.id) ?? sessionId
    } else if (
      ((input.agent === 'omp' || input.agent === 'pi' || input.agent === 'dsh') &&
        record.type === 'session') ||
      (input.agent === 'droid' && record.type === 'session_start')
    ) {
      sessionId = extractString(record.id)
      cwd = extractString(record.cwd)
    } else if (input.agent === 'copilot') {
      const copilot = extractCopilotSessionRecordIdentity(record)
      sessionId ??= copilot?.sessionId ?? null
      cwd ??= copilot?.cwd ?? null
    } else if (input.agent === 'muse') {
      for (const entry of unwrapMuseLogRecords(record)) {
        const stream = asRecord(entry.stream)
        const entrySessionId =
          stream?.kind === 'session' ? extractString(stream.id) : extractString(entry.session_id)
        if (entrySessionId && sessionId && entrySessionId !== sessionId) {
          museSessionMismatch = true
        }
        const payloadRecord = asRecord(asRecord(entry.payload)?.record)
        if (entry.payload_type === 'runtime.session.metadata') {
          cwd ??= extractString(payloadRecord?.workspace_root)
        } else if (entry.payload_type === 'runtime.session.route_facts') {
          cwd ??= extractString(payloadRecord?.cwd)
        }
      }
    }
    return cwd !== null
  }

  return {
    /** True once the line stream has given the conversation's folder. */
    observe(line: string): boolean {
      return observeRecord(parseJsonObject(line))
    },
    identity,
    async validate() {
      await assertAdoptedSourceIdentity(
        input.source,
        await identity(),
        input.agent !== 'codex',
        input.signal,
        input.agent
      )
    }
  }
}

// Windows file systems resolve bucket names without case, as the agents' own lookups do.
function isWorkspaceCwdBucket(agent: AgentType, filePath: string, cwd: string): boolean {
  const fold = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name)
  if (agent === 'grok') {
    const encoded = grokEncodedCwdDirName(cwd)
    return encoded !== null && fold(basename(dirname(dirname(filePath)))) === fold(encoded)
  }
  return (
    agent === 'claude' &&
    encodeClaudeProjectPaths(cwd).some((encoded) =>
      isClaudeProjectOwnBucketName(fold(basename(dirname(filePath))), fold(encoded))
    )
  )
}

async function readAdoptedOpenCodeIdentity(
  dbPath: string,
  source: AdoptedTranscriptSource,
  signal?: AbortSignal,
  agent?: 'zcode'
): Promise<AdoptedSourceIdentity> {
  const metadata = await readOpenCodeTranscriptSignalViaWorker(
    { dbPath, sessionId: source.providerSessionId, ...(agent ? { agent } : {}) },
    signal
  )
  return { sessionId: metadata ? source.providerSessionId : null, cwd: metadata?.cwd ?? null }
}

export async function validateAdoptedOpenCodeSource(
  dbPath: string,
  source: AdoptedTranscriptSource,
  signal?: AbortSignal,
  agent?: 'zcode'
): Promise<void> {
  await assertAdoptedSourceIdentity(
    source,
    await readAdoptedOpenCodeIdentity(dbPath, source, signal, agent),
    true,
    signal,
    agent
  )
}

// Agents record their folder in the opening records, so reading stops there; one record may hold
// a pasted image, so the bound matches the import's record limit.
const ADOPTED_FOLDER_HEAD_BYTES = 16 * 1024 * 1024
const ADOPTED_SUMMARY_BYTES = 1024 * 1024

function folderCheckedTranscriptAgent(agent: AgentType) {
  // Droid, Kimi, and DSH load a session only in the folder it was saved in.
  if (agent === 'droid' || agent === 'kimi' || agent === 'dsh' || agent === 'qoder-cn') {
    return agent
  }
  const transcriptAgent = agent === 'pi' ? 'omp' : resolveNativeChatTranscriptAgent(agent)
  return transcriptAgent === 'codex' ? null : transcriptAgent
}

/** Whether create refuses a conversation saved in another folder. */
export function adoptionChecksFolder(agent: AgentType): boolean {
  return folderCheckedTranscriptAgent(agent) !== null
}

/** The folder an adopted conversation resumes in: the workspace, or the sub-folder it was saved in.
 *  Read from the transcript's opening records only; refuses another folder and leaves any other
 *  outcome, including which conversation the file holds, to the full import. Hermes moves a
 *  conversation into whatever folder loads it, so another folder resumes in the workspace. */
type AdoptedTranscriptFolderInput = {
  agent: AgentType
  filePath: string
  source: AdoptedTranscriptSource
  signal?: AbortSignal
}

export async function resolveAdoptedTranscriptFolder(
  input: AdoptedTranscriptFolderInput
): Promise<string> {
  const { source } = input
  const transcriptAgent = folderCheckedTranscriptAgent(input.agent)
  try {
    let actual: { cwd: string | null } | null = null
    if (input.agent === 'hermes') {
      const session = await parseHermesSqliteSessionViaWorker({
        dbPath: input.filePath,
        sessionId: source.providerSessionId,
        platform: process.platform
      })
      actual = { cwd: session?.cwd ?? null }
    } else if (input.agent === 'kimi') {
      actual = { cwd: await readKimiWireSessionWorkDir(input.filePath) }
    } else if (transcriptAgent === 'opencode') {
      actual = await readAdoptedOpenCodeIdentity(
        input.filePath,
        source,
        input.signal,
        input.agent === 'zcode' ? 'zcode' : undefined
      )
    } else if (transcriptAgent) {
      actual = await readAdoptedTranscriptHeadIdentity(input)
    }
    if (!actual?.cwd) {
      return source.workspaceCwd
    }
    const folder = await adoptedSourceFolder(
      source.workspaceCwd,
      actual.cwd,
      input.signal,
      input.agent
    )
    if (folder === null && input.agent !== 'hermes') {
      throw otherFolderRefusal()
    }
    return folder ?? source.workspaceCwd
  } catch (error) {
    const refusal = isAgentSessionRefusalError(error) ? error.refusal : null
    if (refusal?.code === 'agent_session_identity_required' && refusal.details?.otherFolder) {
      throw error
    }
    return source.workspaceCwd
  }
}

async function readAdoptedTranscriptHeadIdentity(input: AdoptedTranscriptFolderInput) {
  const observer = adoptedTranscriptSourceObserver({
    ...input,
    maxSourceBytes: ADOPTED_SUMMARY_BYTES
  })
  // Grok records its folder in the conversation summary, not in the transcript.
  if (input.agent !== 'grok') {
    const found = new AbortController()
    try {
      const raw = createReadStream(input.filePath, {
        end: ADOPTED_FOLDER_HEAD_BYTES - 1,
        signal: input.signal ? AbortSignal.any([input.signal, found.signal]) : found.signal
      })
      await decodeTranscriptStream(
        isZstdTranscriptPath(input.filePath) ? zstdTranscriptStream(raw) : raw,
        input.filePath,
        0,
        (line) => {
          if (observer.observe(line)) {
            found.abort()
          }
          return null
        },
        false
      )
    } catch (error) {
      if (!found.signal.aborted || input.signal?.aborted) {
        throw error
      }
    }
  }
  return observer.identity()
}
