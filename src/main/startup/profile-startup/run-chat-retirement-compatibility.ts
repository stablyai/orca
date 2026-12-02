import type { probeJournalRunChatWriterFloor } from '../../native-chat/agent-session-journal/database/journal-writer-floor-probe'
import { ProfileStateDatabaseOpenError } from '../../persistence/profile-state/database/profile-state-database-errors'
import { formatProfileStateNewerSchema } from '../../persistence/profile-state/startup/profile-state-startup-failure'

const SUPPORTED_WRITER_VERSION = 0

export async function assertRunChatRetirementCompatibility(
  floorRead: ReturnType<typeof probeJournalRunChatWriterFloor>
): Promise<void> {
  const floor = await floorRead
  if (typeof floor === 'number' && floor > SUPPORTED_WRITER_VERSION) {
    throw new ProfileStateDatabaseOpenError('newer-schema', formatProfileStateNewerSchema())
  }
}
