import { readJournalRunChatWriterFloor } from '../../native-chat/agent-session-journal/database/journal-run-chat-writer-floor'
import { ProfileStateDatabaseOpenError } from '../../persistence/profile-state/database/profile-state-database-errors'
import { formatProfileStateNewerSchema } from '../../persistence/profile-state/startup/profile-state-startup-failure'

const SUPPORTED_WRITER_VERSION = 0

export function assertRunChatRetirementCompatibility(userDataPath: string): void {
  const floor = readJournalRunChatWriterFloor(userDataPath)
  if (typeof floor === 'number' && floor > SUPPORTED_WRITER_VERSION) {
    throw new ProfileStateDatabaseOpenError('newer-schema', formatProfileStateNewerSchema())
  }
}
