import { constants } from 'node:fs'
import { access, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { claudeTranscriptPathIn } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'

// Claude names a transcript after its session id; anything else could step out of `projects`.
const SESSION_FILE_ID = /^[\w.-]+$/

const isReadable = (path: string): Promise<boolean> =>
  access(path, constants.R_OK).then(
    () => true,
    () => false
  )

/** Whether Claude running in `configDir` can read the conversation's transcript: at its known
 *  path under that folder, else in any of that folder's project folders. */
export async function canReadClaudeTranscript(
  session: { id: string; transcriptPath?: string },
  configDir: string
): Promise<boolean> {
  const known = claudeTranscriptPathIn(session.transcriptPath, configDir)
  if (known) {
    return isReadable(known)
  }
  if (!SESSION_FILE_ID.test(session.id)) {
    return false
  }
  const projects = join(configDir, 'projects')
  const names = await readdir(projects).catch((): string[] => [])
  const found = await Promise.all(
    names.map((name) => isReadable(join(projects, name, `${session.id}.jsonl`)))
  )
  return found.includes(true)
}
