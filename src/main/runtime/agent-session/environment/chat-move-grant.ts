import { createHmac } from 'node:crypto'

// Bind a command to one live child without exposing the spawn token to its tools.
export function chatMoveGrant(sessionId: string, spawnToken: string): string {
  return createHmac('sha256', spawnToken)
    .update('orca.chat.move.v1\0')
    .update(sessionId)
    .digest('hex')
}
