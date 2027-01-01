// Enforces safe Ask-for-approval permissions on existing chats before delivering external-input automation runs.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  type AgentChatPermissionChoice,
  type NewChatPermissionSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { Bot } from '#shared/bot-types'
import { resolveExistingChatAutomationPermission } from '#shared/bots/permissions/bot-external-reach-policy'
import { botDeclaredPermissionModes } from '../bot-permission-mode'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

export type BotAutomationPermissionContext = {
  /** True when the automation or run consumes external input. */
  externalInput?: boolean
  /** Explicit per-automation permission mode override, if configured. */
  explicitPermissionMode?: AgentChatPermissionChoice
  /** True only when the owner explicitly authorized the automation's permission override. */
  explicitPermissionModeOwnerAuthorized?: boolean
}

type ExistingChatPermissionHost = {
  deps: {
    store: {
      readOnly?: boolean
      deletedChats: { hasSession(sessionId: string): boolean }
      isSessionUnreadable(sessionId: string): boolean
      getRecord(sessionId: string): {
        provider: string
        permissionMode?: string
        lease: { runtimeFence: number | null }
      } | null
    }
  }
  mutations: {
    setOption(
      caller: { callerKey: string },
      params: {
        envelope: {
          sessionId: string
          clientOperationId: string
          expectedRuntimeFence: number | null
          payloadFingerprint: string
        }
        key: string
        value: string
      }
    ): Promise<{ ok: boolean }>
  }
}

const EXISTING_CHAT_SAFE_PERMISSION_ERROR =
  'Could not switch this chat to Ask for approval before running an external-input automation.'

/** Ensures an existing chat meets the external-input safety default before admitting a prompt; refuses if it cannot be applied. */
export async function enforceExistingChatAutomationPermission(
  runtime: OrcaRuntimeService | null,
  bot: Bot,
  sessionId: string,
  permission?: BotAutomationPermissionContext,
  override?: {
    host: () => Promise<ExistingChatPermissionHost>
    getSettings: () => NewChatPermissionSettings
  }
): Promise<void> {
  if (!permission?.externalInput) {
    return
  }
  if (
    (bot.allowExternalFullAccess === true && permission.explicitPermissionMode === undefined) ||
    (permission.explicitPermissionModeOwnerAuthorized === true &&
      (permission.explicitPermissionMode === 'full-access' ||
        permission.explicitPermissionMode === 'own'))
  ) {
    return
  }
  if (!override && !runtime) {
    throw new Error(EXISTING_CHAT_SAFE_PERMISSION_ERROR)
  }
  const host = override ? await override.host() : await requireStructuredHost(runtime!)
  const { store } = host.deps
  const record =
    store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)
      ? null
      : store.getRecord(sessionId)
  if (!record) {
    throw new Error(EXISTING_CHAT_SAFE_PERMISSION_ERROR)
  }
  const settings = override
    ? override.getSettings()
    : runtime!.parts.host.requireStore().getSettings()
  const requiredMode = resolveExistingChatAutomationPermission({
    bot,
    chatAgent: record.provider,
    chatPermissionMode: record.permissionMode,
    externalInput: permission.externalInput,
    explicitPermissionMode: permission.explicitPermissionMode,
    explicitPermissionModeOwnerAuthorized: permission.explicitPermissionModeOwnerAuthorized,
    settings,
    declaredModes: botDeclaredPermissionModes(settings, record.provider)
  })
  if (!requiredMode || record.permissionMode === requiredMode) {
    return
  }
  if (store.readOnly) {
    throw new Error(EXISTING_CHAT_SAFE_PERMISSION_ERROR)
  }
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: requiredMode }
  const result = await host.mutations.setOption(
    { callerKey: `bot:${bot.id}` },
    {
      envelope: {
        sessionId,
        clientOperationId: mintAgentSessionOperationId(Date.now()),
        expectedRuntimeFence: record.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.setOption',
          sessionId,
          fields
        })
      },
      ...fields
    }
  )
  if (!result.ok) {
    throw new Error(EXISTING_CHAT_SAFE_PERMISSION_ERROR)
  }
}
