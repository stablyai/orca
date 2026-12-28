import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ZcodePlanSite } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { zcodeBotMcpServers, type ZcodeSessionMcpServer } from '../../../bots/tools/bot-tools-zcode'
import { SessionMcpTools, withSessionMcpToolsEnv } from '../../../mcp-servers/session-mcp-tools'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  resolveZcodeRuntime,
  zcodeInheritedEnvToDelete,
  type ZcodeRuntimeKind
} from './zcode-runtime-resolution'
import { clearZcodeInstructions, writeZcodeInstructions } from './zcode-structured-instructions'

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
  appVersion?: string
  preferredSite?: ZcodePlanSite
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
    const runtime = await resolveZcodeRuntime(environment, commandSettings)

    // Standing instructions (e.g. Bot preamble) reach ZCode via AGENTS.md, re-read on start & compact.
    const instructions = await basis.instructions()
    await (instructions ? writeZcodeInstructions(cwd, instructions) : clearZcodeInstructions(cwd))

    const tools = basis.readOnly ? SessionMcpTools.none : await basis.toolServers(false)
    const mcpServers = zcodeBotMcpServers(tools)

    // Isolate tool-free (tidy-up) runs in a throwaway ZCODE_STORAGE_DIR so they never pollute user history.
    let scratchStorageDir: string | null = null
    if (basis.toolFree) {
      scratchStorageDir = await mkdtemp(join(tmpdir(), 'orca-zcode-toolfree-'))
    }

    const accountHomePath = agentSessionAccountHomePath(basis.record.accountHome)
    const explicitSessionDb =
      environment.ZCODE_SESSION_DB_PATH?.trim() || environment.ZCODE_SESSION_DB?.trim()
    const storageEnv: Record<string, string> = scratchStorageDir
      ? {
          ZCODE_STORAGE_DIR: scratchStorageDir,
          ZCODE_SESSION_DB_PATH: join(scratchStorageDir, 'db.sqlite')
        }
      : accountHomePath
        ? {
            ZCODE_STORAGE_DIR: accountHomePath,
            ZCODE_SESSION_DB_PATH:
              explicitSessionDb || join(accountHomePath, 'cli', 'db', 'db.sqlite')
          }
        : {}
    const env = withSessionMcpToolsEnv(
      {
        ...environment,
        ...runtime.extraEnv,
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
      inheritedEnvToDelete: zcodeInheritedEnvToDelete(environment),
      launch: {
        command: runtime.command,
        args: [...runtime.prefixArgs, 'app-server', '--stdio'],
        runtimeKind: runtime.kind,
        ...(runtime.appVersion ? { appVersion: runtime.appVersion } : {}),
        ...(commandSettings.zcodePlanSite ? { preferredSite: commandSettings.zcodePlanSite } : {}),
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
                await rm(scratchStorageDir!, { recursive: true, force: true }).catch(() => {})
              }
            }
          : {})
      }
    }
  }
}
