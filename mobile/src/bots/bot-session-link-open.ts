import { openMobileStructuredSession } from '../session/native-chat/agent-session/open-mobile-structured-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botLinkRoute, type BotLinkComputerAnswer } from './bot-link-host-reads'
import type { BotSessionLinkTarget } from './bot-link-target'
import { locateBotSessionLink, type LocatedBotSession } from './bot-session-link-locate'

export async function openBotSessionLink(
  first: LocatedBotSession,
  target: BotSessionLinkTarget,
  computers: readonly BotLinkComputerAnswer[],
  clientFor: (hostId: string) => RpcClient | null,
  signal: AbortSignal
) {
  const deadline = performance.now() + 15_000
  let writes = 0
  let refusals = 0
  const open = (session: LocatedBotSession) =>
    openMobileStructuredSession({
      signal,
      timeoutMs: Math.max(0, deadline - performance.now()),
      botLinkTarget: session.authority,
      client: session.client,
      current: session.current,
      onBeforeWrite: () => writes++,
      onFrameRefused: () => refusals++,
      source: { kind: 'notification', sessionId: session.sessionId, worktreeId: session.worktreeId }
    })
  const opened = await open(first)
  const id = botLinkRoute(first.computer)
  // Never replay a reveal or activation. The alternate must authorize the same conversation itself.
  const retry = writes === refusals && (refusals > 0 || !first.current())
  if (retry && id && first.runtimeId && !target.hostKey && !signal.aborted) {
    const twins = computers.filter((host) => host !== first.computer && botLinkRoute(host) === id)
    const alternate = await locateBotSessionLink(target, twins, clientFor, signal, deadline)
    if (
      alternate.kind === 'open' &&
      first.runtimeId === alternate.session.runtimeId &&
      alternate.session.sessionId === first.sessionId &&
      alternate.session.worktreeId === first.worktreeId &&
      alternate.session.authority.leadSessionId === first.authority.leadSessionId &&
      alternate.session.authority.workerDispatchId === first.authority.workerDispatchId
    ) {
      return { session: alternate.session, opened: await open(alternate.session) }
    }
  }
  return { session: first, opened }
}
