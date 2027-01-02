import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { AgentModelCatalogProbe } from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  closeDisposableZcodeServer,
  createZcodeAppServerConnection
} from '../../app-server/zcode-app-server-connection'
import { asJsonRecord } from '../../app-server/zcode-json-record'
import { buildZcodeProviderRuntimeHeadersReply } from '../credentials/zcode-account-config-push'
import { resolveZcodeAppServer } from '../launch/zcode-app-server-launch'
import { zcodeRuntimePreferences } from '../launch/zcode-runtime-preferences'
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
    const {
      command,
      args,
      env: serverEnv,
      envToDelete,
      account,
      unknownPreferences
    } = await resolveZcodeAppServer(baseEnv, commandSettings)
    const scratchStorageDir = await mkdtemp(join(tmpdir(), 'orca-zcode-catalog-'))
    const workspacePath = options?.cwd ?? options?.workspacePath ?? scratchStorageDir

    const answerRequest = (
      conn: ReturnType<typeof createZcodeAppServerConnection>,
      method: string,
      params: unknown,
      id: number | string
    ): void => {
      if (method === 'session/requestRuntimePreferences') {
        conn.respond(id, zcodeRuntimePreferences(unknownPreferences))
        return
      }
      if (method === 'session/readReplyLanguage') {
        conn.respond(id, { language: null })
        return
      }
      if (method === 'interaction/requestProviderRuntimeHeaders') {
        const reply = buildZcodeProviderRuntimeHeadersReply(params, account)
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
      ...serverEnv,
      // Isolate probe sessions from the user's real ~/.zcode/cli/db/db.sqlite.
      ZCODE_STORAGE_DIR: scratchStorageDir,
      ZCODE_SESSION_DB_PATH: join(scratchStorageDir, 'db.sqlite')
    }
    let connection: ReturnType<typeof createZcodeAppServerConnection> | null = null

    try {
      const createdConnection = createZcodeAppServerConnection(
        {
          command,
          args,
          envToDelete,
          cwd: workspacePath,
          env
        },
        {
          onRequest: (method, params, id) => {
            answerRequest(createdConnection, method, params, id)
          }
        },
        { lifetime: 'one-shot' }
      )
      connection = createdConnection

      await createdConnection.spawned
      await account?.push(createdConnection, options?.signal)

      const created = await createdConnection.request<Record<string, unknown>>(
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
      if (connection) {
        await closeDisposableZcodeServer(connection)
      }
      await removeTree(scratchStorageDir).catch(() => {})
    }
  }
}
