// Settings' side of shared API keys. Only Orca's own renderer reaches these channels. Showing or
// copying a value, and a change to where a key may go or who may use it, need the same owner check as
// a saved password.
import { clipboard, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  ApiKeyAttach,
  ApiKeyAuditRecord,
  ApiKeyCopyResult,
  ApiKeyDeleteResult,
  ApiKeyEditResult,
  ApiKeyEntry,
  ApiKeyFields,
  ApiKeyRevealResult,
  ApiKeysStatus,
  ApiKeyStoreResult
} from '../../../shared/api-keys/api-keys-types'
import { readBrowserPasswordAgentAccess } from '../../../shared/browser/passwords/browser-password-agent-access'
import { normalizeVaultScope } from '../../../shared/agent-secrets/vault-scope'
import { readApiKeyMethods } from '../../../shared/api-keys/api-key-use-limits'
import { confirmBrowserPasswordOwner } from '../../browser-passwords/browser-password-reauth'
import { apiKeyAuditLog } from '../../api-keys/api-key-audit-log'
import { apiKeyReachChanged } from '../../api-keys/api-key-reach'
import { apiKeyStore } from '../../api-keys/api-key-store'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'

// Chrome clears a copied password after two minutes; a copied key gets the same.
const CLIPBOARD_CLEAR_MS = 120_000
/** Counts copies, so only the clear the latest copy scheduled may run: copying again restarts it. */
let copies = 0

const UNTRUSTED = {
  ok: false,
  reason: 'unavailable',
  message: 'Not available here.'
} as const

function args(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? { ...raw } : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readAttach(value: unknown): ApiKeyAttach | null {
  const raw = args(value)
  if (raw.kind === 'header') {
    const prefix = text(raw.prefix)
    return {
      kind: 'header',
      header: text(raw.header),
      ...(prefix ? { prefix } : {})
    }
  }
  return raw.kind === 'query' ? { kind: 'query', param: text(raw.param) } : null
}

/** The form's fields as typed; the store checks each one. */
function readFields(raw: Record<string, unknown>): ApiKeyFields | null {
  const attach = readAttach(raw.attach)
  const agentAccess = readBrowserPasswordAgentAccess(raw.agentAccess)
  const allowedMethods = readApiKeyMethods(raw.allowedMethods)
  const dailyLimit = raw.dailyLimit
  // A missing limit is refused, not read as none: no limit is only ever chosen.
  if (
    !attach ||
    !agentAccess ||
    !Array.isArray(raw.allowedHosts) ||
    !allowedMethods ||
    !(dailyLimit === null || typeof dailyLimit === 'number')
  ) {
    return null
  }
  const envName = text(raw.envName).trim()
  const scope = raw.scope !== undefined ? normalizeVaultScope(raw.scope) : undefined
  return {
    name: text(raw.name),
    service: text(raw.service),
    allowedHosts: raw.allowedHosts.filter((host): host is string => typeof host === 'string'),
    attach,
    envAllowed: raw.envAllowed === true,
    ...(envName ? { envName } : {}),
    agentAccess,
    // The store refuses no method at all, or a limit out of range.
    allowedMethods,
    dailyLimit,
    ...(scope && scope.kind !== 'global' ? { scope } : {})
  }
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function handle<T>(
  ipc: IpcHandleRegistrar,
  channel: string,
  handler: (raw: Record<string, unknown>) => T | Promise<T>,
  untrusted: T
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler(channel)
  }
  ipc.handle(channel, (event: IpcMainInvokeEvent, raw: unknown) =>
    isTrustedBrowserRenderer(event.sender) ? handler(args(raw)) : untrusted
  )
}

export function registerApiKeysIpcHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  handle<ApiKeysStatus>(ipc, 'apiKeys:getStatus', () => apiKeyStore().status(), {
    available: false,
    reason: 'Not available here.'
  })

  handle<ApiKeyStoreResult<ApiKeyEntry[]>>(
    ipc,
    'apiKeys:list',
    () => apiKeyStore().list(),
    UNTRUSTED
  )

  handle<ApiKeyEditResult>(
    ipc,
    'apiKeys:add',
    (raw) => {
      const fields = readFields(raw)
      if (!fields) {
        return {
          ok: false,
          reason: 'invalid',
          message: 'Fill in every field.'
        }
      }
      const note = optionalText(raw.note)
      return apiKeyStore().add({
        ...fields,
        value: text(raw.value),
        ...(note !== undefined ? { note } : {})
      })
    },
    UNTRUSTED
  )

  handle<ApiKeyEditResult>(
    ipc,
    'apiKeys:update',
    async (raw) => {
      const id = text(raw.id)
      const fields = readFields(raw)
      if (!id || !fields) {
        return {
          ok: false,
          reason: 'invalid',
          message: 'Fill in every field.'
        }
      }
      const list = await apiKeyStore().list()
      if (!list.ok) {
        return list
      }
      const current = list.value.find((entry) => entry.id === id)
      if (!current) {
        return { ok: false, reason: 'not-found' }
      }
      if (
        apiKeyReachChanged(current, fields) &&
        !(await confirmBrowserPasswordOwner(
          'change where an API key may go or which agents can use it'
        ))
      ) {
        return { ok: false, reason: 'auth-failed' }
      }
      const value = optionalText(raw.value)
      const note = optionalText(raw.note)
      // `current` is what the owner was asked about, or not; the store refuses if it changed since.
      return apiKeyStore().update(
        {
          ...fields,
          id,
          // An empty value box keeps the saved key.
          ...(value ? { value } : {}),
          ...(note !== undefined ? { note } : {})
        },
        current
      )
    },
    UNTRUSTED
  )

  handle<ApiKeyDeleteResult>(
    ipc,
    'apiKeys:delete',
    async (raw) => {
      const deleted = await apiKeyStore().delete(text(raw.id))
      return deleted.ok
        ? { ok: true }
        : {
            ok: false,
            reason: deleted.reason === 'not-found' ? 'not-found' : 'unavailable'
          }
    },
    { ok: false, reason: 'unavailable' }
  )

  handle<ApiKeyRevealResult>(
    ipc,
    'apiKeys:reveal',
    async (raw) => {
      const id = text(raw.id)
      if (!id) {
        return { ok: false, reason: 'unavailable' }
      }
      if (!(await confirmBrowserPasswordOwner('show an API key'))) {
        return { ok: false, reason: 'auth-failed' }
      }
      const value = await apiKeyStore().value(id)
      const note = await apiKeyStore().note(id)
      if (!value.ok) {
        return {
          ok: false,
          reason: value.reason === 'not-found' ? 'not-found' : 'unavailable'
        }
      }
      return note.ok
        ? { ok: true, value: value.value, note: note.value }
        : { ok: false, reason: 'unavailable' }
    },
    { ok: false, reason: 'unavailable' }
  )

  handle<ApiKeyCopyResult>(
    ipc,
    'apiKeys:copy',
    async (raw) => {
      const id = text(raw.id)
      if (!id) {
        return { ok: false, reason: 'unavailable' }
      }
      if (!(await confirmBrowserPasswordOwner('copy an API key'))) {
        return { ok: false, reason: 'auth-failed' }
      }
      const value = await apiKeyStore().value(id)
      if (!value.ok) {
        return {
          ok: false,
          reason: value.reason === 'not-found' ? 'not-found' : 'unavailable'
        }
      }
      const copied = value.value
      await clipboard.writeText(copied)
      const copy = ++copies
      setTimeout(() => {
        // Never wipe something the user copied afterwards, the same key copied again included.
        void clipboard.readText().then((current) => {
          if (current === copied && copy === copies) {
            clipboard.clear()
          }
        })
      }, CLIPBOARD_CLEAR_MS).unref?.()
      return { ok: true }
    },
    { ok: false, reason: 'unavailable' }
  )

  handle<ApiKeyAuditRecord[] | null>(
    ipc,
    'apiKeys:listAudit',
    async (raw) => {
      const entryId = optionalText(raw.entryId)
      return apiKeyAuditLog().read(entryId ? { entryId } : {})
    },
    null
  )
}
