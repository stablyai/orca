import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  materializePiBranchedSession,
  parsePiSessionTranscript,
  resolvePiCheckpointLeaf
} from './pi-session-branch-prune'

export const copyPiConversation: NonNullable<
  StructuredAgentSessionAdapter['copyConversation']
> = async (input) => {
  input.signal?.throwIfAborted()
  const sourcePath = input.identity.providerHandle?.nativeId?.trim()
  if (!sourcePath) {
    throw new AgentConversationCopyError(
      'Pi could not find the saved session file for this chat. Open the source chat and try again.'
    )
  }
  let raw: string
  try {
    raw = await readFile(sourcePath, 'utf8')
  } catch (error) {
    throw new AgentConversationCopyError(
      'Pi could not read the saved session file for this chat. Open the source chat and try again.',
      { cause: error }
    )
  }
  input.signal?.throwIfAborted()
  const parsed = parsePiSessionTranscript(raw)
  const targetLeafId = resolvePiCheckpointLeaf(parsed, input.checkpoint, sourcePath)
  const materialized = materializePiBranchedSession(parsed, targetLeafId, {
    parentSession: sourcePath,
    ...(input.title !== undefined ? { title: input.title } : {})
  })
  const destinationPath = join(dirname(sourcePath), materialized.fileName)
  const tempPath = durableWriteTempPath(destinationPath, 'pi-fork')
  input.signal?.throwIfAborted()
  await writeFileDurable(tempPath, destinationPath, materialized.content, 0o600)
  return {
    sessionId: materialized.sessionId,
    filePath: destinationPath,
    coverage: { unit: 'pi-entry', ids: materialized.coverageIds }
  }
}
