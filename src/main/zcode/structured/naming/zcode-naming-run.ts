import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import {
  closeDisposableZcodeServer,
  createZcodeAppServerConnection
} from '../../app-server/zcode-app-server-connection'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  ZCODE_ERROR_METHOD_NOT_FOUND,
  ZcodeAppServerRequestError
} from '../../app-server/zcode-app-server-errors'
import { asJsonRecord, readNonEmptyString } from '../../app-server/zcode-json-record'
import {
  buildZcodeProviderRuntimeHeadersReply,
  type ZcodeAccount
} from '../credentials/zcode-account-config-push'
import { resolveZcodeAppServer } from '../launch/zcode-app-server-launch'
import {
  zcodeRuntimePreferences,
  type ZcodeNewerPreference
} from '../launch/zcode-runtime-preferences'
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
  account: ZcodeAccount | undefined,
  unknownPreferences: readonly ZcodeNewerPreference[]
): void {
  if (method === 'session/requestRuntimePreferences') {
    connection.respond(id, zcodeRuntimePreferences(unknownPreferences, { alwaysBackground: false }))
    return
  }
  if (method === 'session/readReplyLanguage') {
    connection.respond(id, { language: null })
    return
  }
  if (method === 'interaction/requestProviderRuntimeHeaders') {
    connection.respond(id, buildZcodeProviderRuntimeHeadersReply(params, account).response)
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
  if (shouldExecute && !shouldExecute()) {
    return null
  }
  const raw = await connection.request<unknown>(
    'workspace/generateText',
    { workspace, selection, prompt, querySource: 'orca-chat-naming', maxOutputTokens: 128 },
    { timeoutMs: NAMING_TIMEOUT_MS, signal }
  )
  const rec = asJsonRecord(raw)
  return typeof rec?.text === 'string'
    ? rec.text.trim()
    : typeof rec?.content === 'string'
      ? rec.content.trim()
      : ''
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
    const models = parseZcodeAvailableModels(created?.settings)
    const target = models.find(
      (m) => m.id === `${baseSelection.providerId}/${baseSelection.modelId}`
    )
    const effort = target?.defaultEffort ?? target?.efforts[0]?.value
    const updated = await connection.request(
      'session/setModel',
      {
        sessionId: sid,
        persistAsWorkspaceLastUsed: false,
        model: effort ? { ...baseSelection, options: { reasoningLevel: effort } } : baseSelection
      },
      { timeoutMs: 10_000, signal }
    )
    const current = parseZcodeModelSelection(
      asJsonRecord(asJsonRecord(asJsonRecord(updated)?.settings)?.model)?.current
    )
    if (
      current &&
      (current.providerId !== baseSelection.providerId || current.modelId !== baseSelection.modelId)
    ) {
      throw new Error('ZCode did not select the requested naming model')
    }
  }
  await connection.request(
    'session/subscribe',
    { sessionId: sid, deliveryKind: 'desktop-continuous' },
    { timeoutMs: 10_000, signal }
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
      const notification = asJsonRecord(params)
      const ev = asJsonRecord(notification?.event) ?? notification
      if (ev?.sessionId && ev.sessionId !== sid) {
        return
      }
      const payload = asJsonRecord(ev?.payload)
      if (
        ((ev?.type === 'part.delta' && payload?.field === 'text') ||
          (ev?.type === 'model.streaming' && payload?.kind === 'text_delta')) &&
        typeof payload.delta === 'string'
      ) {
        chunks.push(payload.delta)
        return
      }
      if (ev?.type === 'turn.completed') {
        const streamed = readNonEmptyString(payload?.response) ?? chunks.join('').trim()
        if (streamed) {
          finish(streamed)
          return
        }
        void connection
          .request<unknown>('session/messages', { sessionId: sid }, { timeoutMs: 10_000 })
          .then((msgs) => finish(extractLastAssistantText(msgs) ?? ''))
          .catch((err) => finish(null, err))
      } else if (ev?.type === 'turn.failed') {
        const detail =
          readNonEmptyString(asJsonRecord(payload?.error)?.message) ??
          readNonEmptyString(payload?.error) ??
          'ZCode naming turn failed'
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
  const {
    command,
    args,
    env: serverEnv,
    envToDelete,
    account,
    unknownPreferences
  } = await resolveZcodeAppServer(baseEnv, commandSettings)
  // Use ZCODE_STORAGE_DIR (not ZCODE_HOME) so naming runs never touch ~/.zcode/cli/db/db.sqlite.
  const scratchStorageDir = await mkdtemp(join(tmpdir(), 'orca-zcode-naming-'))

  const env: Record<string, string> = {
    ...serverEnv,
    ZCODE_STORAGE_DIR: scratchStorageDir,
    ZCODE_SESSION_DB_PATH: join(scratchStorageDir, 'db.sqlite')
  }

  let onSessionNotification: ((method: string, params: unknown) => void) | null = null
  const connection = createZcodeAppServerConnection(
    {
      command,
      args,
      envToDelete,
      cwd: scratchStorageDir,
      env
    },
    {
      onNotification: (method, params) => {
        onSessionNotification?.(method, params)
      },
      onRequest: (method, params, id) =>
        handleNamingServerRequest(connection, method, params, id, account, unknownPreferences)
    },
    { lifetime: 'one-shot' }
  )

  try {
    await connection.spawned
    if (input.shouldExecute && !input.shouldExecute()) {
      return null
    }
    await account?.push(connection, input.signal)

    const baseSelection = input.model ? parseZcodeModelSelection(input.model) : null
    if (input.model && !baseSelection) {
      throw new Error('Invalid ZCode naming model. Expected providerId/modelId.')
    }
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
      } catch (error) {
        // A session exposes the requested model's supported reasoning levels.
        if (
          !(error instanceof ZcodeAppServerRequestError) ||
          (error.code !== ZCODE_ERROR_METHOD_NOT_FOUND &&
            !/reasoning level is required/iu.test(error.message))
        ) {
          throw error
        }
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
    await closeDisposableZcodeServer(connection)
    await removeTree(scratchStorageDir).catch(() => {})
  }
}
