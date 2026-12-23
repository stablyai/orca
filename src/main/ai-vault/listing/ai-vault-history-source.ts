import { createHmac, randomBytes } from 'node:crypto'
import { pluginHistorySessionId } from '../../../shared/plugins/workers/plugin-history-session-id'

// Only source paths issued by this desktop process may be probed on a menu click.
const processKey = randomBytes(32)

export function historySourceToken(
  generation: number,
  row: { agent: string; sessionId: string },
  filePath: string
): string {
  return createHmac('sha256', processKey)
    .update(
      JSON.stringify([generation, row.agent, pluginHistorySessionId(row, filePath), filePath])
    )
    .digest('hex')
}
