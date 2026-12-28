import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { createZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { asJsonRecord, readNonEmptyString } from '../../app-server/zcode-json-record'
import {
  buildZcodeProviderRuntimeHeadersReply,
  pushZcodeAccountConfig,
  readZcodeChatCredentials,
  type ZcodePlanCredentials
} from '../credentials/zcode-account-config-push'
import { resolveZcodeRuntime, zcodeInheritedEnvToDelete } from '../launch/zcode-runtime-resolution'
import {
  parseZcodeAvailableModels,
  parseZcodeModelSelection,
  type ZcodeModelRef
} from '../options/zcode-structured-options'

const NAMING_TIMEOUT_MS = 25_000

type NamingWorkspace = { workspaceKey: string; workspacePath: string }

function handleNamingServerRequest(
  connection: ZcodeAppServerConnection,
  method: string,
  params: unknown,
  id: number | string,
  credentials: ZcodePlanCredentials | null
): void {
  if (method === 'session/requestRuntimePreferences') {
    connection.respond(id, {
      askUserQuestionAutoResolutionEnabled: false,
      memoryEnabled: false,
      nativeSearchEnhancementsEnabled: false,
      toolSearchMode: 'off',
      totalTokensReminderEnabled: false,
      agentAlwaysBackgroundEnabled: false
    })
    return
  }
  if (method === 'session/readReplyLanguage') {
    connection.respond(id, { language: 'en' })
    return
  }
  if (method === 'interaction/requestProviderRuntimeHeaders') {
    connection.respond(id, buildZcodeProviderRuntimeHeadersReply(params, credentials).response)
    return
  }
  if (method === 'interaction/requestOfficialMcpAuthHeaders') {
    connection.respondWithError(id, -32000, 'Official MCP auth is unavailable in naming runs')
    return
  }
  if (method === 'interaction/requestPermission') {
    connection.respond(id, { decision: 'deny', reason: 'Text generation run cannot use tools' })
    return
  }
  if (method === 'interaction/requestUserInput') {
    connection.respond(id, { action: 'decline', reason: 'Text generation run is non-interactive' })
    return
  }
  connection.respondWithError(id, -32601, `Unsupported request in naming run: ${method}`)
}

async function generateViaWorkspaceRpc(input: {
  connection: ZcodeAppServerConnection
  workspace: NamingWorkspace
  selection: ZcodeModelRef
  prompt: string
  signal?: AbortSignal
  shouldExecute?: () => boolean
}): Promise<string | null> {
  const { connection, workspace, selection, prompt, signal, shouldExecute } = input
  const tryGenerate = (sel: ZcodeModelRef & { options?: { reasoningLevel: string } }) => {
    if (shouldExecute && !shouldExecute()) {
      return Promise.resolve(null)
    }
    return connection.request<unknown>(
      'workspace/generateText',
      {
        workspace,
        selection: sel,
        prompt,
        querySource: 'orca-chat-naming',
        maxOutputTokens: 128
      },
      { timeoutMs: NAMING_TIMEOUT_MS, signal }
    )
  }
  let raw: unknown
  try {
    raw = await tryGenerate(selection)
  } catch (err) {
    if (!(err instanceof Error) || !/reasoning level is required/iu.test(err.message)) {
      throw err
    }
    try {
      raw = await tryGenerate({ ...selection, options: { reasoningLevel: 'disabled' } })
    } catch {
      raw = await tryGenerate({ ...selection, options: { reasoningLevel: 'low' } })
    }
  }
  if (raw === null) {
    return null
  }
  const rec = asJsonRecord(raw)
  const text =
    typeof rec?.text === 'string'
      ? rec.text.trim()
      : typeof rec?.content === 'string'
        ? rec.content.trim()
        : ''
  return text || null
}

function extractLastAssistantText(messagesResult: unknown): string | null {
  const rec = asJsonRecord(messagesResult)
  const list = Array.isArray(rec?.messages) ? rec.messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const msg = asJsonRecord(list[i])
    const info = asJsonRecord(msg?.info)
    if (info?.role !== 'assistant') {
      continue
    }
    const parts = Array.isArray(msg?.parts) ? msg.parts : []
    const text = parts
      .map((part) => {
        const p = asJsonRecord(part)
        return p?.type === 'text' && typeof p.text === 'string' ? p.text : ''
      })
      .filter(Boolean)
      .join('\n')
      .trim()
    if (text) {
      return text
    }
  }
  return null
}

async function generateViaDeferredSession(input: {
  connection: ZcodeAppServerConnection
  workspace: NamingWorkspace
  baseSelection: ZcodeModelRef | null
  prompt: string
  signal?: AbortSignal
  shouldExecute?: () => boolean
  setNotificationHandler: (fn: ((method: string, params: unknown) => void) | null) => void
}): Promise<string | null> {
  const {
    connection,
    workspace,
    baseSelection,
    prompt,
    signal,
    shouldExecute,
    setNotificationHandler
  } = input
  if (shouldExecute && !shouldExecute()) {
    return null
  }
  const created = asJsonRecord(
    await connection.request<unknown>(
      'session/create',
      {
        workspace,
        persistence: 'deferred',
        titleGenerationEnabled: false,
        toolAllowlist: []
      },
      { timeoutMs: NAMING_TIMEOUT_MS, signal }
    )
  )
  const sid = readNonEmptyString(asJsonRecord(created?.session)?.sessionId)
  if (!sid) {
    throw new Error('ZCode naming session did not return a sessionId')
  }
  if (baseSelection) {
    const models = parseZcodeAvailableModels(created?.availableModels)
    const target = models.find(
      (m) => m.id === `${baseSelection.providerId}/${baseSelection.modelId}`
    )
    const effort = target?.defaultEffort ?? target?.efforts[0]?.value
    await connection
      .request(
        'session/setModel',
        {
          sessionId: sid,
          model: effort ? { ...baseSelection, options: { reasoningLevel: effort } } : baseSelection
        },
        { timeoutMs: 10_000, signal }
      )
      .catch(() => {})
  }
  await connection.request(
    'session/subscribe',
    { sessionId: sid, deliveryKind: 'desktop-continuous' },
    { timeoutMs: 10_000 }
  )
  if (shouldExecute && !shouldExecute()) {
    return null
  }

  return new Promise<string | null>((resolve, reject) => {
    const chunks: string[] = []
    let settled = false
    const finish = (value: string | null, err?: unknown) => {
      if (settled) {
        return
      }
      settled = true
      setNotificationHandler(null)
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (err !== undefined) {
        reject(err)
      } else {
        resolve(value)
      }
    }
    const timer = setTimeout(() => {
      const text = chunks.join('').trim()
      if (text) {
        finish(text)
      } else {
        finish(null, new Error('ZCode naming turn timed out'))
      }
    }, NAMING_TIMEOUT_MS)
    const onAbort = () => finish(null)
    signal?.addEventListener('abort', onAbort, { once: true })

    setNotificationHandler((method, params) => {
      if (method !== 'session/event') {
        return
      }
      const ev = asJsonRecord(asJsonRecord(params)?.event)
      const payload = asJsonRecord(ev?.payload)
      if (
        ev?.type === 'part.delta' &&
        payload?.field === 'text' &&
        typeof payload.delta === 'string'
      ) {
        chunks.push(payload.delta)
        return
      }
      if (ev?.type === 'turn.completed') {
        const streamed = chunks.join('').trim()
        if (streamed) {
          finish(streamed)
          return
        }
        void connection
          .request<unknown>('session/messages', { sessionId: sid }, { timeoutMs: 10_000 })
          .then((msgs) => finish(extractLastAssistantText(msgs) ?? ''))
          .catch((err) => finish(null, err))
      } else if (ev?.type === 'turn.failed') {
        const detail = readNonEmptyString(payload?.error) ?? 'ZCode naming turn failed'
        finish(null, new Error(detail))
      }
    })

    void connection
      .request(
        'session/send',
        { sessionId: sid, content: prompt },
        { timeoutMs: NAMING_TIMEOUT_MS, signal }
      )
      .catch((err) => finish(null, err))
  })
}

export async function runZcodeGenerateText(input: {
  prompt: string
  model?: string
  signal?: AbortSignal
  shouldExecute?: () => boolean
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
}): Promise<string | null> {
  if (input.shouldExecute && !input.shouldExecute()) {
    return null
  }
  const baseEnv = await input.resolveEnvironment()
  const commandSettings = input.resolveCommandSettings?.() ?? {}
  const runtime = await resolveZcodeRuntime(baseEnv, commandSettings)
  // Use ZCODE_STORAGE_DIR (not ZCODE_HOME) so naming runs never touch ~/.zcode/cli/db/db.sqlite.
  const scratchStorageDir = await mkdtemp(join(tmpdir(), 'orca-zcode-naming-'))
  let credentials: ZcodePlanCredentials | null = null

  const env: Record<string, string> = {
    ...baseEnv,
    ...runtime.extraEnv,
    ZCODE_STORAGE_DIR: scratchStorageDir,
    ZCODE_SESSION_DB_PATH: join(scratchStorageDir, 'db.sqlite')
  }
  for (const key of zcodeInheritedEnvToDelete(baseEnv)) {
    delete env[key]
  }

  let onSessionNotification: ((method: string, params: unknown) => void) | null = null
  const connection = createZcodeAppServerConnection(
    {
      command: runtime.command,
      args: [...runtime.prefixArgs, 'app-server', '--stdio'],
      cwd: scratchStorageDir,
      env
    },
    {
      onNotification: (method, params) => {
        onSessionNotification?.(method, params)
      },
      onRequest: (method, params, id) =>
        handleNamingServerRequest(connection, method, params, id, credentials)
    },
    { lifetime: 'one-shot' }
  )

  try {
    await connection.spawned
    if (input.shouldExecute && !input.shouldExecute()) {
      return null
    }
    credentials = await readZcodeChatCredentials(baseEnv, {
      ...(commandSettings.zcodePlanSite ? { preferredSite: commandSettings.zcodePlanSite } : {}),
      ...(runtime.appVersion ? { appVersion: runtime.appVersion } : {})
    })
    if (runtime.kind === 'desktop-bundle') {
      await pushZcodeAccountConfig(connection, credentials, input.signal)
    }

    const baseSelection = input.model ? parseZcodeModelSelection(input.model) : null
    const workspace: NamingWorkspace = {
      workspaceKey: `local:${scratchStorageDir}`,
      workspacePath: scratchStorageDir
    }
    if (baseSelection) {
      try {
        return await generateViaWorkspaceRpc({
          connection,
          workspace,
          selection: baseSelection,
          prompt: input.prompt,
          signal: input.signal,
          shouldExecute: input.shouldExecute
        })
      } catch {
        // Fall through to deferred session default model below.
      }
    }
    return await generateViaDeferredSession({
      connection,
      workspace,
      baseSelection,
      prompt: input.prompt,
      signal: input.signal,
      shouldExecute: input.shouldExecute,
      setNotificationHandler: (fn) => {
        onSessionNotification = fn
      }
    })
  } finally {
    await connection.close({ grace: 'brief' }).catch(() => {})
    await rm(scratchStorageDir, { recursive: true, force: true }).catch(() => {})
  }
}
