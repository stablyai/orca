// Errors the helper answered with, as opposed to failures before it could run the command
// (a spawn error or a timeout), after which the daemon's state is unknown.
const replies = new WeakSet<object>()

export function markAgentBrowserReply<T extends object>(error: T): T {
  replies.add(error)
  return error
}

export function isAgentBrowserReply(error: unknown): boolean {
  return typeof error === 'object' && error !== null && replies.has(error)
}
