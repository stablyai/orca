import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../codex/configuration/agent-state-file-reader'

/** The path can point to a pipe or be replaced between lookup and open. */
export async function readAgentAccessFile(path: string): Promise<string> {
  const { buffer } = await readNodeFileWithinLimit(path, MAX_AGENT_STATE_FILE_BYTES, {
    regularFileOnly: true
  })
  return buffer.toString('utf8')
}
