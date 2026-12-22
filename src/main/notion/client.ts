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
import {
  disconnectOrganisation,
  readOrganisationScope,
  requireOrganisation,
  resolveNotionSlot,
  saveOwnConnection
} from './organisation-connections'
import { normalizeNotionToken, notionRequest } from './notion-request'
import type { NotionSlot } from './notion-slot'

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
  const { organisationId } = args
  try {
    if (organisationId !== undefined) {
      await requireOrganisation(organisationId)
    }
    const token = normalizeNotionToken(args.token)
    const workspace = await checkWorkspace(token)
    await (organisationId === undefined
      ? saveNotionConnection(workspace, token)
      : saveOwnConnection(organisationId, (slot) => saveNotionConnection(workspace, token, slot)))
    return { ok: true, workspace }
  } catch (error) {
    return { ok: false, error: notionErrorMessage(error) }
  }
}

export async function disconnect(organisationId?: string): Promise<void> {
  await (organisationId === undefined
    ? deleteNotionConnection()
    : disconnectOrganisation(organisationId))
}

async function slotStatus(slot?: NotionSlot): Promise<NotionConnectionStatus> {
  const connection = await readNotionConnection(slot)
  return connection ? { connected: true, ...connection } : { connected: false, workspace: null }
}

/** Throws for an organisation this computer does not have, so its state is never guessed. */
export async function getStatus(organisationId?: string): Promise<NotionConnectionStatus> {
  if (organisationId === undefined) {
    return slotStatus()
  }
  const { slot, ...scope } = await readOrganisationScope(organisationId)
  return { ...(await slotStatus(slot)), ...scope }
}

export async function testConnection(organisationId?: string): Promise<NotionConnectResult> {
  try {
    const token = await readNotionToken(await resolveNotionSlot(organisationId))
    if (!token) {
      return { ok: false, error: 'Notion is not connected.' }
    }
    return { ok: true, workspace: await checkWorkspace(token) }
  } catch (error) {
    return { ok: false, error: notionErrorMessage(error) }
  }
}
