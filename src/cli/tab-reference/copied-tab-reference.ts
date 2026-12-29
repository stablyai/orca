import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'

// Copy Tab ID copies the workspace tab id (`orcaTabId`), while `--terminal`/`--to` expect a
// terminal handle and `agent show`/`read`/`send` expect an Orca session id.

type InventoryTab =
  | {
      type: 'terminal'
      id: string
      parentTabId?: string
      leafId?: string
      terminal?: string | null
    }
  | { type: string; id: string }

export type SessionTabsInventory = {
  snapshots: { worktree: string; tabs: InventoryTab[] }[]
}

const TAB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The value of one `key: value` line of a pasted Copy Tab ID block; null when the line is absent. */
function copiedField(value: string, key: string): string | null {
  const prefix = `${key.toLowerCase()}:`
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.toLowerCase().startsWith(prefix)) {
      return trimmed.slice(prefix.length).trim() || null
    }
  }
  return null
}

/** The tab id of a pasted reference: its `orcaTabId` line, or the value itself when unlabeled. */
export function copiedTabValue(value: string): string {
  return copiedField(value, 'orcaTabId') ?? value.trim()
}

/** A pasted Copy Tab ID block, `orcaTabId: <id>` line, or padded id reads as the bare, lower-case UUID. */
function copiedTabId(value: string): string | null {
  const id = copiedTabValue(value)
  return TAB_ID_RE.test(id) ? id.toLowerCase() : null
}

/** Normalize a pasted Copy Tab ID block or tab UUID for `--page`; the runtime resolves tab-id aliases without an extra RPC. */
export function normalizeBrowserPageReference(page: string): string {
  return copiedField(page, 'browserPageId') ?? copiedTabId(page) ?? page
}

export function findTerminalsForTabId(
  inventory: SessionTabsInventory,
  tabId: string
): { leafId: string; handle: string | null }[] {
  const found: { leafId: string; handle: string | null }[] = []
  for (const snapshot of inventory.snapshots) {
    for (const tab of snapshot.tabs) {
      if (tab.type === 'terminal' && 'parentTabId' in tab && tab.parentTabId === tabId) {
        found.push({ leafId: tab.leafId ?? tab.id, handle: tab.terminal ?? null })
      }
    }
  }
  return found
}

// Copy Tab ID gives a chat `structured-agent-session-<sessionId>`; the inventory lists `agent-session:<sessionId>`.
const CHAT_TAB_PREFIXES = ['structured-agent-session-', 'agent-session:']

/** The chat session a copied chat tab id names, read from the id itself; null for anything else. */
export function chatSessionForTabId(value: string): string | null {
  // Reopened chat tabs do not embed the session id, so the block's own line wins.
  const copiedSession = copiedField(value, 'orcaSessionId')
  if (copiedSession) {
    return copiedSession
  }
  const id = copiedTabValue(value)
  const prefix = CHAT_TAB_PREFIXES.find((candidate) => id.startsWith(candidate))
  return prefix ? id.slice(prefix.length) || null : null
}

/** Normalize a copied chat tab id for `agent show`/`read`/`send`; Orca session ids pass through. */
export function normalizeAgentReference(id: string): string {
  return chatSessionForTabId(id) ?? id
}

/** Maps a copied chat or terminal tab id given as a target party; `remote` hosts own their tabs. */
export async function resolveRecipientReference(
  client: RuntimeClient,
  to: string,
  options: { remote?: boolean; flag?: '--terminal' | '--to' } = {}
): Promise<string> {
  const chatSession = chatSessionForTabId(to)
  if (chatSession) {
    return `${ORCA_SESSION_ADDRESS_PREFIX}${chatSession}`
  }
  return options.remote ? to : resolveTerminalReference(client, to, options.flag ?? '--to')
}

/** Only an older host's missing method passes the value through; other failures surface as they are. */
async function callUnlessMissing<Method extends TypedReplyMethod>(
  client: RuntimeClient,
  method: Method,
  params: RpcSendParams<Method> | null
): Promise<RpcResultByMethod[Method] | null>
async function callUnlessMissing(client: RuntimeClient, method: string, params: unknown) {
  try {
    return (await client.call<unknown>(method, params)).result
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_5)) {
      return null
    }
    throw error
  }
}

function copiedTerminalTabId(value: string): string | null {
  const explicit = copiedField(value, 'terminalTabId')
  if (explicit) {
    return TAB_ID_RE.test(explicit) ? explicit.toLowerCase() : explicit
  }
  return copiedTabId(value)
}

/** Maps a copied terminal tab id to its terminal handle; handles and other values pass through. */
export async function resolveTerminalReference(
  client: RuntimeClient,
  terminal: string,
  /** The flag the caller read the value from, so recovery steps name the flag to retry with. */
  flag: '--terminal' | '--to' = '--terminal'
): Promise<string> {
  const tabId = copiedTerminalTabId(terminal)
  if (!tabId) {
    return terminal
  }
  const inventory = await callUnlessMissing(client, 'session.tabs.listAll', null)
  const panes =
    inventory && Array.isArray(inventory.snapshots) ? findTerminalsForTabId(inventory, tabId) : []
  if (panes.length === 0) {
    return terminal
  }
  const handles = panes.flatMap((pane) => (pane.handle ? [pane.handle] : []))
  if (panes.length === 1 && handles.length === 1) {
    return handles[0]
  }
  if (handles.length === 0) {
    throw new RuntimeClientError(
      'terminal_not_ready',
      `Tab ${tabId} has no running terminal yet.`,
      { nextSteps: ['Open the tab in Orca, then retry.'] }
    )
  }
  // A split tab holds several terminals; picking one would act on a pane the user did not mean.
  throw new RuntimeClientError(
    'invalid_argument',
    `Tab ${tabId} holds ${panes.length} terminals. Pass one of their handles as ${flag}.`,
    { nextSteps: handles.map((handle) => `${flag} ${handle}`) }
  )
}
