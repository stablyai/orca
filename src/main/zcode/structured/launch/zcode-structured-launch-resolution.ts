import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { zcodeBotMcpServers, type ZcodeSessionMcpServer } from '../../../bots/tools/bot-tools-zcode'
import { SessionMcpTools, withSessionMcpToolsEnv } from '../../../mcp-servers/session-mcp-tools'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { ZcodeAccount } from '../credentials/zcode-account-config-push'
import type { ZcodeNewerPreference } from './zcode-runtime-preferences'
import type { ZcodeRuntimeKind } from './zcode-runtime-resolution'
import { zcodeSessionStorage } from './zcode-session-storage'
import { resolveZcodeAppServer } from './zcode-app-server-launch'
import { prepareZcodeInstructions } from './zcode-structured-instructions'

type ZcodeLaunchBasis = {
  record: AgentSessionRecord
  permissionMode?: AgentChatPermissionChoice
  readOnly: ReadOnlySessionMode | null
  toolFree: boolean
  launchDirectory: () => Promise<string>
  environment: () => Promise<Record<string, string>>
  commandSettings: () => StructuredAgentCommandSettings
  instructions: () => Promise<string | null>
  toolServers: (cachedOnly: boolean) => Promise<SessionMcpTools>
}

type ZcodeLaunchIdentity = {
  providerHandle?: AgentSessionProviderHandle | null
}

export type ZcodeStructuredResolvedLaunch = {
  command: string
  args: string[]
  runtimeKind: ZcodeRuntimeKind
  account?: ZcodeAccount
  /** Preferences this build refuses, so Orca must not send them. */
  unknownPreferences?: readonly ZcodeNewerPreference[]
  instructions?: string
  cwd: string
  env: Record<string, string>
  envToDelete: string[]
  resumeSessionId: string | null
  forkedFromSessionId: string | null
  initialModel?: string
  initialEffort?: string
  initialInteractionMode?: string
  permissionMode?: AgentChatPermissionChoice
  readOnly: ReadOnlySessionMode | null
  mcpServers: ZcodeSessionMcpServer[]
  release?: () => Promise<void>
}

export function zcodeStructuredLaunchPart() {
  return async (basis: ZcodeLaunchBasis, identity: ZcodeLaunchIdentity) => {
    const cwd = await basis.launchDirectory()
    const environment = await basis.environment()
    const commandSettings = basis.commandSettings()
    const {
      env: serverEnv,
      envToDelete,
      ...server
    } = await resolveZcodeAppServer(environment, commandSettings)

    const instructions = await prepareZcodeInstructions(cwd, await basis.instructions())
    const tools = basis.readOnly ? SessionMcpTools.none : await basis.toolServers(false)
    const mcpServers = zcodeBotMcpServers(tools)

    // Isolate tool-free (tidy-up) runs in a throwaway ZCODE_STORAGE_DIR so they never pollute user history.
    let scratchStorageDir: string | null = null
    if (basis.toolFree) {
      scratchStorageDir = await mkdtemp(join(tmpdir(), 'orca-zcode-toolfree-'))
    }

    const storageEnv = scratchStorageDir
      ? {
          ZCODE_STORAGE_DIR: scratchStorageDir,
          ZCODE_SESSION_DB_PATH: join(scratchStorageDir, 'db.sqlite')
        }
      : zcodeSessionStorage(basis.record.accountHome, environment)
    const env = withSessionMcpToolsEnv(
      {
        ...serverEnv,
        ...storageEnv
      },
      tools
    )

    const head = agentSessionProviderHandleChainHead(basis.record.providerHandleChain)?.handle
    const pendingFork = basis.record.rewind?.providerFork
    const resumeFromFork =
      pendingFork && pendingFork.replacesSessionId === head?.nativeId ? pendingFork.sessionId : null
    const resumeSessionId =
      resumeFromFork ?? head?.nativeId ?? identity.providerHandle?.nativeId ?? null
    const forkedFromSessionId = resumeFromFork && pendingFork ? pendingFork.sourceSessionId : null

    const savedOptions = basis.record.options ?? {}

    return {
      env,
      inheritedEnvToDelete: envToDelete,
      launch: {
        ...server,
        instructions,
        resumeSessionId,
        forkedFromSessionId,
        ...(savedOptions.model ? { initialModel: savedOptions.model } : {}),
        ...(savedOptions.effort ? { initialEffort: savedOptions.effort } : {}),
        ...(savedOptions.interactionMode
          ? { initialInteractionMode: savedOptions.interactionMode }
          : {}),
        ...(basis.permissionMode ? { permissionMode: basis.permissionMode } : {}),
        readOnly: basis.readOnly,
        mcpServers,
        ...(scratchStorageDir
          ? {
              release: async () => {
                await removeTree(scratchStorageDir!).catch(() => {})
              }
            }
          : {})
      }
    }
  }
}
