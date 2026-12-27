import type { AgentType } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import { readRuntimeStatusProbe } from '../../../../transport/connection/runtime-status-probe'
import {
  AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY,
  codexSpeedPick,
  type NativeChatSessionOptionSettingsMutation
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import type { StructuredSessionOptionPick } from '../../../../../../src/shared/agent-session/options/structured-agent-session-options'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { nativeChatSessionOptionsWrite } from './mobile-native-chat-options-operations'

type SpeedPick = { implicitSpeed?: boolean; fastServiceTier?: string }

// Forward session-scoped picks to the owning host so bot chats keep their model without altering global defaults.
export function writeMobileNativeChatSessionOptions(
  client: RpcClient,
  mutation: NativeChatSessionOptionSettingsMutation,
  speed?: SpeedPick
): Promise<void> {
  if (mutation.type !== 'apply-picks' || !mutation.sessionId?.trim()) {
    return Promise.resolve()
  }
  const fastServiceTier = speed?.fastServiceTier
  const pick: NativeChatSessionOptionSettingsMutation =
    !speed?.implicitSpeed &&
    codexSpeedPick(mutation) &&
    readRuntimeStatusProbe(client)?.capabilities?.includes(
      AGENT_SESSION_EXPLICIT_CODEX_SPEED_CAPABILITY
    )
      ? { ...mutation, explicitSpeed: true, ...(fastServiceTier && { fastServiceTier }) }
      : mutation
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the composer supplies a validated agent and option pair with wider static types.
  const params = pick as Parameters<typeof nativeChatSessionOptionsWrite.request>[1]
  return nativeChatSessionOptionsWrite
    .request(client, params)
    .then(() => undefined)
    .catch(() => undefined)
}

export function persistMobileStructuredOptionPicks(args: {
  client: RpcClient | null
  agent: AgentType
  picks: readonly StructuredSessionOptionPick[]
  sessionId?: string | null
  speed?: SpeedPick
}): Promise<void> {
  const { agent, client, picks, sessionId } = args
  if (!client || picks.length === 0) {
    return Promise.resolve()
  }
  const normalizedSessionId = sessionId?.trim() || undefined
  const mutation: NativeChatSessionOptionSettingsMutation = {
    type: 'apply-picks',
    agent,
    picks: [...picks],
    ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {})
  }
  return writeMobileNativeChatSessionOptions(client, mutation, args.speed)
}
