import { join } from 'node:path'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { AgentSessionWorkflowAgentTranscript } from '../../../shared/agent-session/background-tasks/agent-session-workflow-agent-transcript'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isAgentChildWorkWorkflowAgentId } from '../../../shared/agent-status/child-work/agent-status-child-work-workflow'
import { subagentTranscriptsDirFor } from '../../ai-vault/scanners/claude/session-scanner-subagent-transcripts'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import {
  nativeChatLineDecoderForAgent,
  readNativeChatTranscriptTailFile
} from '../../native-chat/transcript-tail-reader'
import {
  wslGatedReaddir,
  wslGatedStat
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

const MAX_ROWS = 400
const MISSING = { status: 'missing' } as const

/** Where each opened agent's file was found, so a live view does not search again on every read. */
const found = new BoundedMap<string, string>({ maxEntries: 128 })

/** A file that is not there is an answer; any other failure is the caller's to retry. */
function absent<T>(value: T): (error: unknown) => T {
  return (error) => {
    if (isDefinitiveAbsence(error)) {
      return value
    }
    throw error
  }
}

type ClaudeConversation = Pick<
  AgentSessionConversationView,
  'sessionId' | 'providerHandleChain' | 'launchDirectory' | 'location'
>

/** `<session>/subagents/workflows/<run>/agent-<id>.jsonl`, looked up only under this session's transcript. */
export async function findClaudeWorkflowAgentTranscript(
  sessionFilePath: string,
  agentId: string,
  signal?: AbortSignal
): Promise<string | null> {
  if (!isAgentChildWorkWorkflowAgentId(agentId)) {
    return null
  }
  const runs = join(subagentTranscriptsDirFor(sessionFilePath), 'workflows')
  const entries = await wslGatedReaddir(runs, 'exact', signal).catch(absent([]))
  for (const run of entries) {
    if (!run.isDirectory()) {
      continue
    }
    const name = `agent-${agentId}.jsonl`
    const files = await wslGatedReaddir(join(runs, run.name), 'exact', signal).catch(absent([]))
    // A link's own type is neither, so one never leads out of the run.
    if (files.some((file) => file.name === name && file.isFile())) {
      return join(runs, run.name, name)
    }
  }
  return null
}

async function locate(
  conversation: ClaudeConversation,
  agentId: string,
  signal?: AbortSignal
): Promise<string | null> {
  // An account move or a rewind continues the chat under a new id; its earlier runs stay with the old one.
  const ids = new Set(
    conversation.providerHandleChain.map((link) => link.handle.nativeId).toReversed()
  )
  const { wslDistro } = conversation.location
  for (const id of ids) {
    const file = await resolveSessionFilePath(
      'claude',
      id,
      {
        ...(conversation.launchDirectory ? { cwd: conversation.launchDirectory } : {}),
        hostOnly: !wslDistro
      },
      signal
    )
    const path = file && (await findClaudeWorkflowAgentTranscript(file, agentId, signal))
    if (path) {
      return path
    }
  }
  return null
}

export async function readClaudeWorkflowAgentTranscript(
  conversation: ClaudeConversation,
  { agentId, revision }: { agentId: string; revision?: string },
  signal?: AbortSignal
): Promise<AgentSessionWorkflowAgentTranscript> {
  const key = `${conversation.sessionId}\0${agentId}`
  const path = found.get(key) ?? (await locate(conversation, agentId, signal))
  if (!path) {
    return MISSING
  }
  const file = await wslGatedStat(path, 'exact', signal).catch(absent(null))
  const decode = nativeChatLineDecoderForAgent('claude')
  if (!file || !decode) {
    found.delete(key)
    return MISSING
  }
  found.set(key, path)
  const current = `${file.size}:${file.mtimeMs}`
  if (current === revision) {
    return { status: 'unchanged' }
  }
  const { messages, hasMore } = await readNativeChatTranscriptTailFile(
    path,
    MAX_ROWS,
    decode,
    false,
    undefined,
    null,
    signal,
    undefined,
    true
  )
  return { status: 'read', revision: current, messages, hasMore }
}
