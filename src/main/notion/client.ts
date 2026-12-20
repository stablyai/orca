import type {
  NotionConnectArgs,
  NotionConnectionStatus,
  NotionConnectResult,
  NotionWorkspace
} from '../../shared/notion/notion-types'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'
import {
  deleteNotionConnection,
  readNotionConnection,
  readNotionToken,
  saveNotionConnection
} from './credential-store'
import { NotionApiError } from './notion-api-error'
import { normalizeNotionToken, notionRequest } from './notion-request'

type NotionBotUser = {
  id?: unknown
  type?: unknown
  name?: unknown
  bot?: { workspace_name?: unknown } | null
}

/** `users/me` identifies the integration's bot and the workspace its token is scoped to. */
async function checkWorkspace(token: string): Promise<NotionWorkspace> {
  const user = await notionRequest<NotionBotUser>(token, '/v1/users/me')
  if (typeof user.id !== 'string' || user.type !== 'bot') {
    throw new NotionApiError('This token is not a Notion internal integration token.')
  }
  const workspaceName = user.bot?.workspace_name
  return {
    botId: user.id,
    botName: typeof user.name === 'string' ? user.name : null,
    workspaceName: typeof workspaceName === 'string' ? workspaceName : null
  }
}

export function notionErrorMessage(error: unknown, fallback = 'Notion connection failed.'): string {
  return error instanceof NotionApiError || error instanceof CredentialDecryptionError
    ? error.message
    : fallback
}

export async function connect(args: NotionConnectArgs): Promise<NotionConnectResult> {
  try {
    const token = normalizeNotionToken(args.token)
    const workspace = await checkWorkspace(token)
    await saveNotionConnection(workspace, token)
    return { ok: true, workspace }
  } catch (error) {
    return { ok: false, error: notionErrorMessage(error) }
  }
}

export async function disconnect(): Promise<void> {
  await deleteNotionConnection()
}

export async function getStatus(): Promise<NotionConnectionStatus> {
  const connection = await readNotionConnection()
  return connection ? { connected: true, ...connection } : { connected: false, workspace: null }
}

export async function testConnection(): Promise<NotionConnectResult> {
  try {
    const token = await readNotionToken()
    if (!token) {
      return { ok: false, error: 'Notion is not connected.' }
    }
    return { ok: true, workspace: await checkWorkspace(token) }
  } catch (error) {
    return { ok: false, error: notionErrorMessage(error) }
  }
}
