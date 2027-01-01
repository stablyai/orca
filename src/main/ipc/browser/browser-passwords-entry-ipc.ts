import { clipboard, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  BrowserPasswordProtectedActionResult,
  BrowserPasswordEntryDetailsResult,
  BrowserPasswordEntryEditResult
} from '#shared/browser/passwords/browser-passwords-types'
import { toBrowserPasswordOrigin } from '../../browser-passwords/browser-password-origin'
import { confirmBrowserPasswordOwner } from '../../browser-passwords/browser-password-reauth'
import type { BrowserPasswordStoreResult } from '../../browser-passwords/browser-password-vault-file'
import { deleteBrowserPasswordVault } from '../../browser-passwords/browser-password-vaults'
import {
  handleBrowserPasswordsChannel,
  readBrowserPasswordsVaultRequest
} from './browser-passwords-ipc-request'

// Chrome clears a copied password after two minutes.
const CLIPBOARD_CLEAR_MS = 120_000

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** A site as people type it: a bare host gets https, then only its origin is kept. */
function siteOrigin(site: string): string | null {
  const trimmed = site.trim()
  return toBrowserPasswordOrigin(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
}

function editFailure(result: BrowserPasswordStoreResult<unknown>): BrowserPasswordEntryEditResult {
  if (result.ok) {
    return { ok: true }
  }
  if (result.reason === 'duplicate' || result.reason === 'invalid-password') {
    return { ok: false, reason: result.reason }
  }
  return { ok: false, reason: result.reason === 'invalid-origin' ? 'invalid-site' : 'unavailable' }
}

export function registerBrowserPasswordsEntryHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  let pendingClipboardClear: ReturnType<typeof setTimeout> | null = null
  let clipboardClearGeneration = 0

  handleBrowserPasswordsChannel(
    'browserPasswords:getEntryDetails',
    async (event, raw): Promise<BrowserPasswordEntryDetailsResult> => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      const entryId = request ? text(request.args.entryId) : ''
      if (!request || !entryId) {
        return { ok: false, reason: 'unavailable' }
      }
      if (!(await confirmBrowserPasswordOwner('show a saved password'))) {
        return { ok: false, reason: 'auth-failed' }
      }
      const password = request.vault.getPassword(entryId)
      const note = request.vault.getNote(entryId)
      if (!password.ok) {
        return { ok: false, reason: password.reason === 'not-found' ? 'not-found' : 'unavailable' }
      }
      if (!note.ok) {
        return { ok: false, reason: 'unavailable' }
      }
      return { ok: true, password: password.value, note: note.value }
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:copyPassword',
    async (event, raw): Promise<BrowserPasswordProtectedActionResult> => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      const entryId = request ? text(request.args.entryId) : ''
      if (!request || !entryId) {
        return { ok: false, reason: 'unavailable' }
      }
      if (!(await confirmBrowserPasswordOwner('copy a saved password'))) {
        return { ok: false, reason: 'auth-failed' }
      }
      const password = request.vault.getPassword(entryId)
      if (!password.ok) {
        return { ok: false, reason: password.reason === 'not-found' ? 'not-found' : 'unavailable' }
      }
      const copied = password.value
      await clipboard.writeText(copied)
      if (pendingClipboardClear !== null) {
        clearTimeout(pendingClipboardClear)
      }
      const generation = ++clipboardClearGeneration
      pendingClipboardClear = setTimeout(() => {
        pendingClipboardClear = null
        // Why compare first: never wipe something the user copied afterwards.
        void clipboard.readText().then((current) => {
          if (generation === clipboardClearGeneration && current === copied) {
            clipboard.clear()
          }
        })
      }, CLIPBOARD_CLEAR_MS)
      pendingClipboardClear.unref?.()
      return { ok: true }
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:addEntry',
    (event, raw): BrowserPasswordEntryEditResult => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      if (!request) {
        return { ok: false, reason: 'unavailable' }
      }
      const origin = siteOrigin(text(request.args.site))
      const username = text(request.args.username).trim()
      if (!origin) {
        return { ok: false, reason: 'invalid-site' }
      }
      const matches = request.vault.findForOrigin(origin)
      if (matches.ok && matches.value.exact.some((entry) => entry.username === username)) {
        return { ok: false, reason: 'duplicate' }
      }
      const added = request.vault.add({ origin, username, password: text(request.args.password) })
      const note = text(request.args.note)
      return editFailure(
        added.ok && note ? request.vault.updateNote(added.value.entry.id, note) : added
      )
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:updateEntry',
    (event, raw): BrowserPasswordEntryEditResult => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      const entryId = request ? text(request.args.entryId) : ''
      if (!request || !entryId) {
        return { ok: false, reason: 'unavailable' }
      }
      const { vault, args } = request
      const steps = [
        () => vault.updateUsername(entryId, text(args.username).trim()),
        () => vault.updatePassword(entryId, text(args.password)),
        () => vault.updateNote(entryId, text(args.note))
      ]
      for (const step of steps) {
        const result = step()
        if (!result.ok) {
          return editFailure(result)
        }
      }
      return { ok: true }
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:deleteEntry',
    (event, raw): boolean => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      const entryId = request ? text(request.args.entryId) : ''
      return Boolean(request && entryId && request.vault.remove(entryId).ok)
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:deleteAll',
    async (event, raw): Promise<BrowserPasswordProtectedActionResult> => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      if (!request) {
        return { ok: false, reason: 'unavailable' }
      }
      if (!(await confirmBrowserPasswordOwner('delete all saved passwords', { always: true }))) {
        return { ok: false, reason: 'auth-failed' }
      }
      return deleteBrowserPasswordVault(request.vault).ok
        ? { ok: true }
        : { ok: false, reason: 'unavailable' }
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:listNever',
    (event, raw): string[] | null => {
      const listed = readBrowserPasswordsVaultRequest(event, raw)?.vault.listNever()
      return listed?.ok ? listed.value : null
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:removeNever',
    (event, raw): boolean => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      const origin = request ? text(request.args.origin) : ''
      return Boolean(request && origin && request.vault.removeNever(origin).ok)
    },
    ipc
  )
}
