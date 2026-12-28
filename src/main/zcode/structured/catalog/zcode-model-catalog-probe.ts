import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentModelCatalogProbe } from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { createZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection'
import { asJsonRecord } from '../../app-server/zcode-json-record'
import {
  buildZcodeProviderRuntimeHeadersReply,
  pushZcodeAccountConfig,
  readZcodeChatCredentials,
  type ZcodePlanCredentials
} from '../credentials/zcode-account-config-push'
import { resolveZcodeRuntime, zcodeInheritedEnvToDelete } from '../launch/zcode-runtime-resolution'
import { parseZcodeAvailableModels } from '../options/zcode-structured-options'

const CATALOG_PROBE_TIMEOUT_MS = 15_000

export type ZcodeModelCatalogProbeDeps = {
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
}

export function createZcodeModelCatalogProbe(
  deps: ZcodeModelCatalogProbeDeps
): AgentModelCatalogProbe {
  return async (_accountHome, options): Promise<AgentModelCatalogSuccess> => {
    const baseEnv = await deps.resolveEnvironment()
    const commandSettings = deps.resolveCommandSettings?.() ?? {}
    const runtime = await resolveZcodeRuntime(baseEnv, commandSettings)
    const scratchStorageDir = await mkdtemp(join(tmpdir(), 'orca-zcode-catalog-'))
    const workspacePath = options?.cwd ?? options?.workspacePath ?? scratchStorageDir

    // Buffer early server asks until credentials finish loading so startup asks are never dropped.
    let credentialsReady = false
    let credentials: ZcodePlanCredentials | null = null
    const bufferedRequests: { method: string; params: unknown; id: number | string }[] = []

    const answerRequest = (
      conn: ReturnType<typeof createZcodeAppServerConnection>,
      method: string,
      params: unknown,
      id: number | string
    ): void => {
      if (method === 'session/requestRuntimePreferences') {
        conn.respond(id, {
          askUserQuestionAutoResolutionEnabled: false,
          memoryEnabled: false,
          nativeSearchEnhancementsEnabled: false,
          toolSearchMode: 'off',
          totalTokensReminderEnabled: false,
          agentAlwaysBackgroundEnabled: true
        })
        return
      }
      if (method === 'session/readReplyLanguage') {
        conn.respond(id, { language: 'en' })
        return
      }
      if (method === 'interaction/requestProviderRuntimeHeaders') {
        const reply = buildZcodeProviderRuntimeHeadersReply(params, credentials)
        conn.respond(id, reply.response)
        return
      }
      if (method === 'interaction/requestOfficialMcpAuthHeaders') {
        conn.respondWithError(id, -32000, 'Official MCP auth is unavailable during catalog probe')
        return
      }
      conn.respondWithError(id, -32601, `Unsupported probe request: ${method}`)
    }

    const env: Record<string, string> = {
      ...baseEnv,
      ...runtime.extraEnv,
      // Isolate probe sessions from the user's real ~/.zcode/cli/db/db.sqlite.
      ZCODE_STORAGE_DIR: scratchStorageDir,
      ZCODE_SESSION_DB_PATH: join(scratchStorageDir, 'db.sqlite')
    }
    const envToDelete = zcodeInheritedEnvToDelete(baseEnv)
    for (const key of envToDelete) {
      delete env[key]
    }

    const connection = createZcodeAppServerConnection(
      {
        command: runtime.command,
        args: [...runtime.prefixArgs, 'app-server', '--stdio'],
        cwd: workspacePath,
        env
      },
      {
        onRequest: (method, params, id) => {
          if (!credentialsReady) {
            bufferedRequests.push({ method, params, id })
            return
          }
          answerRequest(connection, method, params, id)
        }
      },
      { lifetime: 'one-shot' }
    )

    try {
      await connection.spawned
      credentials = await readZcodeChatCredentials(baseEnv, {
        ...(commandSettings.zcodePlanSite ? { preferredSite: commandSettings.zcodePlanSite } : {}),
        ...(runtime.appVersion ? { appVersion: runtime.appVersion } : {})
      })
      credentialsReady = true
      for (const req of bufferedRequests.splice(0)) {
        answerRequest(connection, req.method, req.params, req.id)
      }

      if (runtime.kind === 'desktop-bundle') {
        await pushZcodeAccountConfig(connection, credentials, options?.signal)
      }

      const created = await connection.request<Record<string, unknown>>(
        'session/create',
        {
          workspace: {
            workspaceKey: `local:${workspacePath}`,
            workspacePath
          },
          persistence: 'deferred',
          titleGenerationEnabled: false
        },
        { timeoutMs: CATALOG_PROBE_TIMEOUT_MS, signal: options?.signal }
      )

      const settings = asJsonRecord(created)?.settings ?? null
      const models = parseZcodeAvailableModels(settings)
      return {
        models,
        origin: 'probe'
      }
    } finally {
      await connection.close({ grace: 'brief' }).catch(() => {})
      await rm(scratchStorageDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}
