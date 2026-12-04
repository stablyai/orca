import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AntigravityQuotaLaunch } from '../../antigravity/antigravity-quota-evidence'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { ownsAntigravityQuotaCredential } from '../../rate-limits/providers/antigravity/antigravity-usage-credential-gate'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSession } from './acp-structured-session-contract'
import { isAcpReadySession, type AcpStructuredChild } from './children/acp-structured-child'
type Prompt = { turnItemId: string; modelId: string }
const launches = new WeakMap<AcpStructuredConnection, { enabled: () => boolean; prompt?: Prompt }>()
export function noteAgyQuotaLaunch(
  connection: AcpStructuredConnection,
  launch: AcpStructuredLaunch,
  accountId: string | undefined,
  enabled?: () => boolean
): void {
  if (launch.spec.agent !== 'antigravity' || !enabled?.()) {
    return
  }
  const login = launch.preparedAccount
  const oauth = !connection.kept && savedChatAuthIsPersonal(launch.antigravityChatAuth)
  const prepared =
    login && !('foreign' in login) && login.key === accountId && login.failure === undefined
  if (!oauth || !accountId || !prepared) {
    return
  }
  const env = resolveProviderChildEnv(launch, process.env)
  if (ownsAntigravityQuotaCredential(env, resolveAntigravityHostHome(env, process.platform))) {
    launches.set(connection, { enabled })
  }
}
export function witnessAgyQuotaPrompt(
  session: AcpStructuredSession,
  clientMessageId: string,
  dispatch: () => void
): void {
  const launch = launches.get(session.connection)
  const modelId =
    launch?.enabled() && !session.turns.running ? session.options.concreteModelId() : undefined
  if (launch) {
    delete launch.prompt
  }
  dispatch()
  const turn = modelId && session.lane.promptTurnIdentity(clientMessageId)
  if (launch && modelId && turn) {
    launch.prompt = { turnItemId: agentJournalItemKey(turn), modelId }
  }
}
export function readAgyQuotaLaunch(
  session: AcpStructuredChild | undefined,
  fence: number,
  turnItemId: string
): AntigravityQuotaLaunch | undefined {
  const active = isAcpReadySession(session) && session.fence === fence && !session.closeRequested
  if (
    !active ||
    session.connection.closed ||
    session.turns.running ||
    session.turns.holdsSteers ||
    session.lane.openTurnId !== null
  ) {
    return undefined
  }
  const launch = launches.get(session.connection)
  const prompt = launch?.enabled() ? launch.prompt : undefined
  return prompt?.turnItemId === turnItemId && prompt.modelId === session.options.concreteModelId()
    ? { fence, modelId: prompt.modelId, hostCredential: true }
    : undefined
}
