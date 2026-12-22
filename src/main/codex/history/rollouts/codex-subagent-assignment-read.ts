import { resolveRuntimePath } from '../../../../shared/file-access/cross-platform-path'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  readTranscriptSlice,
  transcriptFileStat
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { codexSubagentParentThreadId } from '../../app-server/shared-servers/codex-shared-server-frames'
import { codexDatedRolloutRelativePath } from '../resume/codex-session-resume-home'
import { parseCodexRolloutThreadId } from './codex-rollout-thread-id'
import {
  codexAssignmentEnvelope,
  createAssignmentMatcher,
  headerOf,
  codexAssignmentFromParentCalls,
  type CodexRecoveredAssignment,
  type CodexAssignmentEnvelope
} from './codex-subagent-assignment-records'

const CHILD_PREFIX_BYTES = 16 * 1024 * 1024
const PARENT_CHUNK_BYTES = 4 * 1024 * 1024
const HEADER_BYTES = 64 * 1024

function nativePath(value: string, distro: string | null): string {
  return process.platform === 'win32' && distro && value.startsWith('/')
    ? toWindowsWslUncPath(value, distro)
    : value
}

function trustedRolloutPath(
  thread: Record<string, unknown>,
  threadId: string,
  codexHome: string,
  distro: string | null
): string | null {
  const providerPath = readString(thread, 'path')
  if (thread.id !== threadId || !providerPath || providerPath.endsWith('.zst')) {
    return null
  }
  const path = nativePath(providerPath, distro)
  return parseCodexRolloutThreadId(path)?.threadId === threadId.toLowerCase() &&
    codexDatedRolloutRelativePath(
      resolveRuntimePath(nativePath(codexHome, distro), 'sessions'),
      path
    )
    ? path
    : null
}

/** Read one named helper's rollout, never enumerate sessions or inspect developer instructions. */
export async function readCodexSubagentAssignment(input: {
  connection: Pick<CodexAppServerConnection, 'request'>
  childThreadId: string
  parentThreadId: string
  codexHome: string
  wslDistro: string | null
  signal: AbortSignal
}): Promise<CodexRecoveredAssignment | null> {
  const { childThreadId, parentThreadId, connection, codexHome, wslDistro, signal } = input
  const childResult = await connection.request(
    'thread/read',
    { threadId: childThreadId, includeTurns: false },
    { timeoutMs: 2_000 }
  )
  signal.throwIfAborted()
  if (codexSubagentParentThreadId(childResult) !== parentThreadId) {
    return null
  }
  const child = readRecord(readRecord(childResult).thread)
  const childPath = trustedRolloutPath(child, childThreadId, codexHome, wslDistro)
  if (!childPath) {
    return null
  }
  const spawn = readRecord(readRecord(readRecord(child.source).subAgent).thread_spawn)
  return readCodexSubagentAssignmentFiles({
    ...input,
    childPath,
    acceptsEnvelope: (envelope) =>
      (child.parentThreadId === undefined || child.parentThreadId === parentThreadId) &&
      (spawn.agent_path === undefined || spawn.agent_path === envelope.agentPath),
    parentPath: async () => {
      const parentResult = await connection.request(
        'thread/read',
        { threadId: parentThreadId, includeTurns: false },
        { timeoutMs: 2_000 }
      )
      signal.throwIfAborted()
      return trustedRolloutPath(
        readRecord(readRecord(parentResult).thread),
        parentThreadId,
        codexHome,
        wslDistro
      )
    }
  })
}

/** Both live and at-rest named files share the same bounded reads and child/parent checks. */
export async function readCodexSubagentAssignmentFiles(input: {
  childThreadId: string
  parentThreadId: string
  childPath: string
  parentPath: () => Promise<string | null>
  codexHome: string
  wslDistro: string | null
  signal: AbortSignal
  acceptsEnvelope?: (envelope: CodexAssignmentEnvelope) => boolean
}): Promise<CodexRecoveredAssignment | null> {
  const { childThreadId, parentThreadId, codexHome, wslDistro, signal } = input
  const childPath = trustedRolloutPath(
    { id: childThreadId, path: input.childPath },
    childThreadId,
    codexHome,
    wslDistro
  )
  if (!childPath) {
    return null
  }
  const prefix = (
    await readTranscriptSlice(childPath, 0, CHILD_PREFIX_BYTES, 'exact', signal)
  ).toString('utf8')
  const envelope = codexAssignmentEnvelope(prefix, childThreadId, parentThreadId)
  if (!envelope || input.acceptsEnvelope?.(envelope) === false) {
    return null
  }
  const inherited = codexAssignmentFromParentCalls(prefix, envelope, true)
  if (inherited.kind === 'found') {
    return inherited.assignment
  }
  if (inherited.kind === 'ambiguous') {
    return null
  }
  const candidate = await input.parentPath()
  const parentPath =
    candidate &&
    trustedRolloutPath(
      { id: parentThreadId, path: candidate },
      parentThreadId,
      codexHome,
      wslDistro
    )
  if (!parentPath) {
    return null
  }
  const header = (await readTranscriptSlice(parentPath, 0, HEADER_BYTES, 'exact', signal))
    .toString('utf8')
    .split('\n', 1)[0]
  const stats = await transcriptFileStat(parentPath, 'exact', signal)
  if (headerOf(header)?.id !== envelope.parentThreadId) {
    return null
  }
  const matcher = createAssignmentMatcher(envelope, false)
  const decoder = new TextDecoder()
  let carry = ''
  let skipping = false
  for (let position = 0; position < stats.size;) {
    signal?.throwIfAborted()
    const bytes = await readTranscriptSlice(
      parentPath,
      position,
      Math.min(PARENT_CHUNK_BYTES, stats.size - position),
      'exact',
      signal
    )
    if (!bytes.length) {
      return null
    }
    position += bytes.length
    const block = decoder.decode(bytes, { stream: position < stats.size })
    let start = 0
    for (let end = block.indexOf('\n'); end >= 0; end = block.indexOf('\n', start)) {
      if (!skipping) {
        matcher.consume(carry + block.slice(start, end))
      }
      carry = ''
      skipping = false
      start = end + 1
    }
    skipping = skipping || carry.length + block.length - start > 256 * 1024
    carry = skipping ? '' : carry + block.slice(start)
  }
  if (carry) {
    matcher.consume(carry)
  }
  const match = matcher.result()
  return match.kind === 'found' ? match.assignment : null
}
