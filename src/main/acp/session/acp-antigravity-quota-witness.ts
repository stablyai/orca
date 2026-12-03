import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AntigravityQuotaLaunch } from '../../antigravity/antigravity-quota-evidence'
import { isAntigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { ownsAntigravityQuotaCredential } from '../../rate-limits/providers/antigravity/antigravity-usage-credential-gate'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSession } from './acp-structured-session-contract'
import { isAcpReadySession, type AcpStructuredChild } from './children/acp-structured-child'

type Prompt = { turnItemId: string; modelId: string }
// The exact spawned child owns the proof. Keep neither a durable record nor the launch's secrets.
const launches = new WeakMap<AcpStructuredConnection, { prompt?: Prompt }>()

export function noteAgyQuotaLaunch(
  connection: AcpStructuredConnection,
  launch: AcpStructuredLaunch,
  accountId: string | undefined
): void {
  const login = launch.preparedAccount
  if (
    launch.spec.agent !== 'antigravity' ||
    connection.kept ||
    !accountId ||
    !login ||
    'foreign' in login ||
    login.key !== accountId ||
    login.failure !== undefined ||
    !launch.accountHome ||
    !isAntigravityHostAccountHome(launch.accountHome) ||
    !savedChatAuthIsPersonal(launch.antigravityChatAuth)
  ) {
    return
  }
  const env = resolveProviderChildEnv(launch, process.env)
  if (ownsAntigravityQuotaCredential(env, resolveAntigravityHostHome(env, process.platform))) {
    launches.set(connection, {})
  }
}

export function witnessAgyQuotaPrompt(
  session: AcpStructuredSession,
  clientMessageId: string,
  dispatch: () => void
): void {
  const launch = launches.get(session.connection)
  const modelId = launch && !session.turns.running ? session.options.concreteModelId() : undefined
  if (launch) {
    delete launch.prompt
  }
  dispatch()
  if (launch && modelId) {
    const turn = session.lane.promptTurnIdentity(clientMessageId)
    if (turn) {
      launch.prompt = { turnItemId: agentJournalItemKey(turn), modelId }
    }
  }
}

export function readAgyQuotaLaunch(
  session: AcpStructuredChild | undefined,
  fence: number,
  turnItemId: string
): AntigravityQuotaLaunch | undefined {
  if (
    !isAcpReadySession(session) ||
    session.fence !== fence ||
    session.closeRequested ||
    session.connection.closed ||
    session.turns.running ||
    session.turns.holdsSteers ||
    session.lane.openTurnId !== null
  ) {
    return undefined
  }
  const prompt = launches.get(session.connection)?.prompt
  return prompt?.turnItemId === turnItemId && prompt.modelId === session.options.concreteModelId()
    ? { fence, modelId: prompt.modelId, hostCredential: true }
    : undefined
}
