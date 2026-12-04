// Settings' side of agent sign-in: who may use a saved login for an agent, and the record of each
// agent login. Agents have no command for either; only Orca's own renderer reaches these channels.
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  readBrowserPasswordAgentAccess,
  type BrowserPasswordAgentAccessResult,
  type BrowserPasswordAgentAuditRecord
} from '../../../shared/browser/passwords/browser-password-agent-access'
import { browserPasswordAgentAuditLog } from '../../browser-passwords/browser-password-agent-audit-log'
import { confirmBrowserPasswordOwner } from '../../browser-passwords/browser-password-reauth'
import {
  handleBrowserPasswordsChannel,
  readBrowserPasswordsVaultRequest
} from './browser-passwords-ipc-request'

export function registerBrowserPasswordsAgentHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  handleBrowserPasswordsChannel(
    'browserPasswords:setAgentAccess',
    async (event, raw): Promise<BrowserPasswordAgentAccessResult> => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      const entryId = typeof request?.args.entryId === 'string' ? request.args.entryId : ''
      const access = readBrowserPasswordAgentAccess(request?.args.access)
      if (!request || !entryId) {
        return { ok: false, reason: 'unavailable' }
      }
      if (!access) {
        return { ok: false, reason: 'invalid' }
      }
      // The same check as showing a password: this decides who may sign in without asking.
      if (!(await confirmBrowserPasswordOwner('change which agents can use a saved password'))) {
        return { ok: false, reason: 'auth-failed' }
      }
      const saved = request.vault.setAgentAccess(entryId, access)
      if (saved.ok) {
        return { ok: true }
      }
      return { ok: false, reason: saved.reason === 'not-found' ? 'not-found' : 'unavailable' }
    },
    ipc
  )

  handleBrowserPasswordsChannel(
    'browserPasswords:listAgentAudit',
    async (event, raw): Promise<BrowserPasswordAgentAuditRecord[] | null> => {
      const request = readBrowserPasswordsVaultRequest(event, raw)
      if (!request) {
        return null
      }
      const entryId = typeof request.args.entryId === 'string' ? request.args.entryId : undefined
      // Filtered while reading, so other profiles' newer records never use up the read cap.
      return browserPasswordAgentAuditLog().read({
        entryId,
        filter: (record) => record.browserProfileId === request.browserProfileId
      })
    },
    ipc
  )
}
