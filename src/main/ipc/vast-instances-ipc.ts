// Window-only: lists the user's Vast.ai instances so the add-host form can be filled from one.
// The key goes in and is never handed back; nothing here changes anything on Vast.ai.
import { ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getSecretStore } from '#shared/secure-storage/secret-store'
import type { VastInstanceListResult, VastKeySaveResult } from '#shared/vast/vast-instance-types'
import {
  clearVastApiKey,
  hasVastApiKey,
  readVastApiKey,
  saveVastApiKey
} from '../vast/vast-api-key-store'
import { listVastInstances } from '../vast/vast-instance-list'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { isFullTrustUIRenderer } from './ui'

const SaveKeyArgs = lazyZodSchema(() => z.object({ key: z.string().trim().min(1).max(512) }))

function requireAppWindow(event: Electron.IpcMainInvokeEvent): void {
  if (!isFullTrustUIRenderer(event.sender)) {
    throw new Error('Unauthorized Vast.ai request sender')
  }
}

async function saveKey(raw: unknown): Promise<VastKeySaveResult> {
  const { key } = SaveKeyArgs.parse(raw)
  // Why: the shared key file falls back to plaintext, and this key can spend the account's money.
  if (!getSecretStore().isEncryptionAvailable()) {
    return { ok: false, reason: 'no-secure-storage' }
  }
  await saveVastApiKey(key)
  return { ok: true }
}

async function listInstances(): Promise<VastInstanceListResult> {
  let key: string | null
  try {
    key = await readVastApiKey()
  } catch {
    // A key this computer can no longer decrypt is as good as none: the picker asks for it again.
    key = null
  }
  return key === null ? { ok: false, reason: 'no-key' } : listVastInstances(key)
}

export function registerVastInstanceHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('vast:hasKey', (event) => {
    requireAppWindow(event)
    return hasVastApiKey()
  })
  ipc.handle('vast:saveKey', (event, raw: unknown) => {
    requireAppWindow(event)
    return saveKey(raw)
  })
  ipc.handle('vast:clearKey', async (event) => {
    requireAppWindow(event)
    await clearVastApiKey()
  })
  ipc.handle('vast:listInstances', (event) => {
    requireAppWindow(event)
    return listInstances()
  })
}
