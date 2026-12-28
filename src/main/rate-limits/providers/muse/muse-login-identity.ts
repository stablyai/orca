import { createHash } from 'node:crypto'

// `account/read` names the signed-in account without a session or a model turn.
export const MUSE_ACCOUNT_ARGS: readonly string[] = ['serve', '--no-session-log']
const ACCOUNT_REQUEST_ID = 2
export const MUSE_ACCOUNT_INPUT = [
  {
    id: 1,
    method: 'initialize',
    params: {
      clientInfo: { name: 'orca', version: '1' },
      capabilities: { experimentalApi: true, userInputDialogs: false }
    }
  },
  { method: 'initialized' },
  { id: ACCOUNT_REQUEST_ID, method: 'account/read', params: {} }
]
  .map((message) => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  .join('')

type AccountReply = { id?: unknown; result?: { state?: unknown; label?: unknown } | null } | null

/** A hash of the signed-in Muse account, or undefined when Muse does not name one. */
export function parseMuseLoginIdentity(stdout: string): string | undefined {
  for (const line of stdout.split('\n')) {
    let reply: AccountReply
    try {
      reply = JSON.parse(line)
    } catch {
      continue
    }
    if (reply?.id !== ACCOUNT_REQUEST_ID) {
      continue
    }
    const { state, label } = reply.result ?? {}
    return state === 'accountLogin' && typeof label === 'string' && label
      ? createHash('sha256').update(label).digest('hex').slice(0, 16)
      : undefined
  }
  return undefined
}
