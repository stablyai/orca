import { rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { AcpListingSession } from '../acp/discovery/acp-model-discovery-policy'
import { findFirstInDirs } from '../native-chat/session-file-resolver'

/** TRAE CLI cannot delete sessions over ACP, so a model listing's session file is removed after exit. */
export async function discardTraeListingSession({
  sessionId,
  accountHomePath
}: AcpListingSession): Promise<void> {
  if (!accountHomePath || !isAbsolute(accountHomePath)) {
    return
  }
  const sessionsRoot = join(accountHomePath, 'sessions')
  const file = await findFirstInDirs('codex', sessionId, [sessionsRoot], {
    includeCompressed: true
  }).catch(() => null)
  if (!file) {
    return
  }
  await Promise.all([
    rm(file, { force: true }),
    rm(`${file}.artifacts`, { recursive: true, force: true })
  ])
}
