import { homedir } from 'node:os'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentCommandSettings,
  type StructuredAgentResolutionOperation
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isMissingProviderExecutable } from '../../../provider-process/provider-executable-missing'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS } from '../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import type {
  AgentModelCatalogLookup,
  AgentModelCatalogProbe
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { AgentModelCatalogUnavailableError } from '../../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import { spawnZcodeAppServerConnection } from '../../../zcode/app-server/zcode-app-server-connection'
import type {
  ZcodeAppServerConnection,
  ZcodeAppServerServerRequest
} from '../../../zcode/app-server/zcode-app-server-connection-types'
import { zcodeHeadlessLaunch } from '../launch/zcode-headless-launch'
import { zcodeDesktopEnvKeys } from '../launch/zcode-structured-launch-resolution'
import {
  pushZcodeAccountConfig,
  readZcodeBuiltinTable
} from '../credentials/zcode-account-config-push'
import type { ZcodeChatCredentials } from '../credentials/zcode-chat-credentials'
import {
  readRecord,
  readString,
  readZcodeCatalogModelRows,
  readZcodeLevelChoices
} from './zcode-model-catalog-rows'

export type ZcodeModelCatalogProbeDeps = {
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  resolveLaunchArgs?: () => Promise<string[]> | string[]
  resolveChatCredentials: () => Promise<ZcodeChatCredentials | null>
}

/** The zcode launch a catalog probe runs: the same bundled-first composition a chat session uses. */
async function zcodeCatalogLaunch(
  environment: NodeJS.ProcessEnv,
  deps: ZcodeModelCatalogProbeDeps
): Promise<{ command: string; args: string[]; env: Record<string, string> }> {
  return zcodeHeadlessLaunch(environment, {
    ...(deps.resolveCommandSettings ? { commandSettings: deps.resolveCommandSettings() } : {}),
    ...(deps.resolveLaunchArgs ? { launchArgs: await deps.resolveLaunchArgs() } : {})
  })
}

/**
 * List a zcode account's models without a chat: boot the same backend a session would run, push
 * the account snapshot, and read the fresh session's `settings.model.available` projection.
 */
export function createZcodeModelCatalogProbe(
  deps: ZcodeModelCatalogProbeDeps
): AgentModelCatalogProbe {
  const resolve = async (
    accountHome: Parameters<AgentModelCatalogProbe>[0],
    cwd?: string,
    _lookup?: AgentModelCatalogLookup,
    operation?: StructuredAgentResolutionOperation
  ) => {
    assertStructuredAgentResolutionCurrent(operation)
    const environment = await deps.resolveEnvironment()
    assertStructuredAgentResolutionCurrent(operation)
    const workspace = cwd ?? requireLegacyAgentSessionAccountHome(accountHome).path ?? homedir()
    // A launch that never resolves (no bundle, no CLI) must surface as "not installed", not as a
    // generic probe failure — the resolution throws outside the run loop's own mapping.
    const launch = await zcodeCatalogLaunch(environment, deps).catch((error: unknown) => {
      if (isAgentSessionPreSpawnError(error) && error.reason === 'cliMissing') {
        throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
      }
      throw error
    })
    return {
      identity: { command: launch.command, args: launch.args, cwd: workspace },
      run: async (
        signal?: AbortSignal,
        runOperation = operation
      ): Promise<AgentModelCatalogSuccess> => {
        assertStructuredAgentResolutionCurrent(runOperation)
        signal?.throwIfAborted()
        // Frames can arrive before the spawn promise settles and while the key store is still
        // being read, so asks buffer here and replay in order once answering can start; a
        // dropped readiness ask would leave the backend waiting forever. `answerProbeAsk`
        // returns nothing, so the phase is explicit rather than read off a call's result.
        const earlyAsks: ZcodeAppServerServerRequest[] = []
        let answer: ((request: ZcodeAppServerServerRequest) => void) | null = null
        let declaredModels: readonly { providerId: string; modelId: string }[] = []
        const connection = await spawnZcodeAppServerConnection(
          {
            command: launch.command,
            args: launch.args,
            cwd: workspace,
            env: launch.env,
            // A desktop parent's ZCODE_* vars leak through the spawn's process-env base and flip
            // the backend out of the protocol this probe speaks.
            envToDelete: zcodeDesktopEnvKeys(environment, launch.env)
          },
          {
            onServerRequest: (request) => (answer ? answer(request) : earlyAsks.push(request))
          }
        )
        try {
          const chatCredentials = await deps.resolveChatCredentials()
          answer = (request) => answerProbeAsk(connection, request, chatCredentials)
          for (const request of earlyAsks.splice(0)) {
            answer(request)
          }
          signal?.throwIfAborted()
          // The backend accepts nothing until its storage boots, which it announces no other way
          // than accepting a session: retry the handshake inside the run's own budget instead of
          // parking the whole budget on a fixed wait (a listing must land while pickers wait).
          const deadline = Date.now() + AGENT_MODEL_CATALOG_PROBE_TIMEOUT_MS
          let subscription: { snapshot?: unknown } | null = null
          let lastError: unknown = new Error('zcode catalog probe gave up before opening a session')
          while (Date.now() < deadline) {
            signal?.throwIfAborted()
            // Each request re-reads the remaining budget: a slow earlier step must not spend
            // the next one's time on top of its own.
            const timeout = () => ({
              timeoutMs: Math.max(1, deadline - Date.now()),
              onReply: () => signal?.throwIfAborted()
            })
            try {
              const table = readZcodeBuiltinTable(
                launch.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ?? null
              )
              const push = await pushZcodeAccountConfig(
                connection,
                table,
                chatCredentials,
                Math.max(1, deadline - Date.now())
              )
              // A refused push leaves only third-party models; advertising account ids the
              // backend cannot select would fake a complete catalog. An unsettled push (storage
              // still booting, a timeout) must not end the loop: the session/create below would
              // succeed and publish a model-less "complete" catalog.
              const pushSettled =
                push.pushed ||
                push.refusedStandaloneAccount ||
                push.refusedUnsupported ||
                table === null ||
                chatCredentials === null
              if (!pushSettled) {
                throw new Error('zcode account push did not land yet')
              }
              declaredModels = push.pushed ? push.declaredModels : []
              assertStructuredAgentResolutionCurrent(runOperation)
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
              const created = (await connection.request(
                'session/create',
                { workspace: { workspacePath: workspace, workspaceKey: workspace } },
                timeout()
              )) as { session?: unknown } | null
              const providerSessionId = readString(
                readRecord(readRecord(created)?.session)?.sessionId
              )
              if (!providerSessionId) {
                throw new Error('zcode catalog probe opened no session')
              }
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
              subscription = (await connection.request(
                'session/subscribe',
                {
                  sessionId: providerSessionId,
                  deliveryKind: 'desktop-continuous',
                  includeSnapshot: true,
                  afterSeq: 0
                },
                timeout()
              )) as { snapshot?: unknown } | null
              break
            } catch (error) {
              lastError = error
              if (isMissingProviderExecutable(error, launch.command)) {
                throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
              }
              await wait(1_000, signal)
            }
          }
          if (!subscription) {
            throw lastError
          }
          assertStructuredAgentResolutionCurrent(runOperation)
          const settings = readRecord(readRecord(subscription?.snapshot)?.settings)
          const model = readRecord(settings?.model)
          // The backend's available names only the live selection; the push's declared ids are
          // the plan's real menu, and the snapshot's thought level menu covers their efforts.
          const thought = readRecord(settings?.thoughtLevel)
          const levelChoices = readZcodeLevelChoices(thought?.available)
          const models = readZcodeCatalogModelRows(model?.available, model?.current, {
            declaredModels,
            fallbackLevels: levelChoices
          })
          if (models.length === 0) {
            throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
          }
          const current = readRecord(model?.current)
          // `settings.model.current` carries providerId/modelId directly (no `ref` wrapper).
          const currentId =
            readString(current?.providerId) && readString(current?.modelId)
              ? `${readString(current?.providerId)}/${readString(current?.modelId)}`
              : undefined
          const currentEffort = readString(readRecord(current?.options)?.reasoningLevel)
          return {
            models,
            origin: 'probe',
            complete: true,
            ...(currentId
              ? {
                  configured: {
                    model: currentId,
                    ...(currentEffort ? { effort: currentEffort } : {})
                  }
                }
              : {})
          }
        } catch (error) {
          if (isMissingProviderExecutable(error, launch.command)) {
            throw new AgentModelCatalogUnavailableError({ reason: 'cliMissing' })
          }
          throw error
        } finally {
          await connection.close().catch(() => false)
        }
      }
    }
  }
  return async (home, options) =>
    (await resolve(home, options?.cwd ?? process.cwd(), 'recover', options?.operation)).run(
      options?.signal,
      options?.operation
    )
}

/** The asks a booting backend sends before it can list anything. */
function answerProbeAsk(
  connection: ZcodeAppServerConnection,
  request: ZcodeAppServerServerRequest,
  chatCredentials: ZcodeChatCredentials | null
): void {
  if (request.method === 'session/requestRuntimePreferences') {
    connection.respond(request.id, {
      nativeSearchEnhancementsEnabled: false,
      memoryEnabled: false,
      askUserQuestionAutoResolutionEnabled: false
    })
    return
  }
  if (request.method === 'interaction/requestProviderRuntimeHeaders') {
    const credentials = chatCredentials
    if (credentials) {
      connection.respond(request.id, {
        headersApplied: true,
        requestAuth: { apiKey: credentials.apiKey }
      })
    } else {
      connection.respondWithError(request.id, -32000, 'no coding plan key is available to Orca')
    }
    return
  }
  connection.respondWithError(request.id, -32601, `Orca does not answer ${request.method}`)
}

function wait(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolveWait) => {
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolveWait()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}
