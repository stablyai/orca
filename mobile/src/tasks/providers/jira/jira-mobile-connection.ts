import type { JiraSite, JiraSiteSelection } from '../../../../../src/shared/jira/jira-types'
import { normalizeJiraSiteUrl } from '#shared/jira/jira-issue-url'
import { isJiraAccessRefused } from '#shared/jira/jira-site-access'
import { translate } from '../../../i18n/mobile-i18n'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { TrackerAccountBinding } from '../../task-list/tracker-account-host'
import { jiraConnectionStatusSchema } from './jira-reply-schema'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { recoverRememberedWrite } from '../../../transport/rpc/remembered-write'
import {
  JiraConnectRefusedError,
  jiraAccountConnect,
  jiraConnectionStatusProbe,
  jiraConnectionStatusRead
} from './mobile-jira-operations'

export type MobileJiraConnection = {
  connected: boolean
  sites: JiraSite[]
  selection: JiraSiteSelection | null
  credentialError: string | null
  unavailableReason: string | null
  /** The phone chose this site, so a status read already out must not put the old one back. */
  sitePicked?: true
  /** No live status has arrived on this connection yet; what shows is empty or kept from before. */
  unread?: true
}

export type JiraLogin = Pick<JiraSite, 'siteUrl' | 'email'>

export type JiraAccountBinding = TrackerAccountBinding & {
  openingSelection: JiraSiteSelection | null
}

const DISCONNECTED: MobileJiraConnection = {
  connected: false,
  sites: [],
  selection: null,
  credentialError: null,
  unavailableReason: null
}

function extractJiraConnection(result: unknown): MobileJiraConnection {
  const decoded = jiraConnectionStatusSchema.safeParse(result)
  if (!decoded.success) {
    return {
      ...DISCONNECTED,
      unavailableReason: translate(
        'tasks.jiraConnect.updateHost',
        'Update Orca on this host to browse Jira on mobile.'
      )
    }
  }
  const status = decoded.data
  const credentialError = status.credentialError?.trim() || null
  if (!status.connected) {
    return { ...DISCONNECTED, credentialError }
  }
  const sites = status.sites ?? []
  return {
    connected: true,
    sites,
    selection: resolveJiraSiteSelection(status, sites),
    credentialError,
    unavailableReason: null
  }
}

// Older hosts can refuse Jira without taking the other task providers down.
export function readJiraConnectionProbeReply(reply: RpcResponse | null): MobileJiraConnection {
  try {
    if (reply) {
      const result = jiraConnectionStatusProbe.interpret(reply)
      if (result.accepted) {
        return extractJiraConnection(result.value)
      }
    }
  } catch {
    // An incompatible advisory reply leaves the remaining providers usable.
  }
  return extractJiraConnection(null)
}

export function reconcileJiraConnection(
  current: MobileJiraConnection,
  next: MobileJiraConnection
): MobileJiraConnection {
  const selected = current.selection
  // A login saved in place of a refused one may be another site, which the host then selects.
  return !isJiraAccessRefused(next.sites, selected) &&
    (selected === 'all' || next.sites.some((site) => site.id === selected))
    ? { ...next, selection: selected }
    : next
}

export function withJiraOpeningSelection(
  connection: MobileJiraConnection,
  selection: JiraSiteSelection | null
): MobileJiraConnection {
  return connection.connected &&
    selection !== null &&
    (selection === 'all' || connection.sites.some((site) => site.id === selection))
    ? { ...connection, selection }
    : connection
}

function jiraLoginKey(login: JiraLogin): string | null {
  try {
    const email = login.email.trim().toLowerCase()
    return email && `${normalizeJiraSiteUrl(login.siteUrl)} ${email}`
  } catch {
    // A site kept from an earlier launch can lack its email.
    return null
  }
}

/** The site this login opens, unless the phone cannot tell that it works. */
export function usableJiraSite(
  connection: MobileJiraConnection,
  login: JiraLogin
): JiraSite | undefined {
  const key = jiraLoginKey(login)
  return key && connection.connected && !connection.credentialError
    ? connection.sites.find((site) => site.accessRefused !== true && jiraLoginKey(site) === key)
    : undefined
}

function resolveJiraSiteSelection(
  status: { selectedSiteId?: string | null; activeSiteId?: string | null },
  sites: readonly JiraSite[]
): JiraSiteSelection | null {
  const selected = status.selectedSiteId
  if (selected === 'all') {
    return 'all'
  }
  if (typeof selected === 'string' && sites.some((site) => site.id === selected)) {
    return selected
  }
  // A disconnected selection falls back to an available site.
  if (
    typeof status.activeSiteId === 'string' &&
    sites.some((site) => site.id === status.activeSiteId)
  ) {
    return status.activeSiteId
  }
  return sites[0]?.id ?? null
}

// Explicit refreshes surface failures instead of presenting a setup prompt.
export async function readJiraConnection(
  client: UnvalidatedRpcRequestPort
): Promise<MobileJiraConnection> {
  return extractJiraConnection(
    jiraConnectionStatusRead.interpret(await jiraConnectionStatusRead.request(client))
  )
}

export function jiraSiteLabel(site: JiraSite): string {
  const name = site.displayName.trim()
  if (name) {
    return name
  }
  return site.siteUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')
}

/** `moved`: Tasks now uses another computer. `unavailable`: nothing was updated. */
export type JiraRefreshOutcome = 'refreshed' | 'moved' | 'unavailable'

export type JiraAccountArgs = JiraLogin & { apiToken: string; clientWriteId?: string }

type JiraSaveOutcome = void | { kind: 'saved-refresh-failed'; target: RpcClient }

export async function saveJiraAccount(
  target: RpcClient,
  args: JiraAccountArgs,
  refresh: () => Promise<void>
): Promise<JiraSaveOutcome> {
  const reply = await jiraAccountConnect.request(target, { ...args, authType: 'cloud' })
  return finishJiraSave(target, reply, refresh)
}

/** How a sign-in whose answer was lost ended; null when the computer cannot say. */
export async function recoverJiraAccount(
  client: RpcClient,
  clientWriteId: string,
  signal: AbortSignal,
  refresh: () => Promise<unknown>
): Promise<JiraSaveOutcome | null> {
  const write = { method: jiraAccountConnect.operation.method, options: { signal } }
  const answer = await recoverRememberedWrite(client, write, clientWriteId)
  return answer && !signal.aborted ? finishJiraSave(client, answer.reply, refresh) : null
}

async function finishJiraSave(
  target: RpcClient,
  reply: RpcResponse,
  refresh: () => Promise<unknown>
): Promise<JiraSaveOutcome> {
  if (!reply.ok && reply.error.code === 'forbidden') {
    throw new JiraConnectRefusedError()
  }
  const result = jiraAccountConnect.interpret(reply)
  if (result.ok !== true) {
    throw new Error(
      result.error ?? translate('tasks.listErrors.connectJiraFailed', 'Failed to connect Jira')
    )
  }
  try {
    await refresh()
  } catch {
    return { kind: 'saved-refresh-failed', target }
  }
}
