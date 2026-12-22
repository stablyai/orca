import { readFile, unlink } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import type { NotionWorkspace } from '../../shared/notion/notion-types'
import type { SecretAtRestProtection } from '../../shared/secure-storage/secret-at-rest-protection'
import {
  inCredentialFileOrder,
  replaceCredentialMetadataFile
} from '../credentials/credential-file-io'
import { readCredentialFileProtection } from '../credentials/credential-file-protection'
import {
  writeCredentialFileAtomic,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import {
  createIntegrationStateFileCache,
  type IntegrationStateFileCache
} from '../credentials/integration-state-file-cache'
import { createIntegrationTokenFileCache } from '../credentials/integration-token-file-cache'
import { connectionPath, makeSlotDir, SHARED_SLOT, tokenPath, type NotionSlot } from './notion-slot'

const connectionCaches = new Map<NotionSlot, IntegrationStateFileCache<NotionWorkspace | null>>()

function connectionCacheFor(slot: NotionSlot): IntegrationStateFileCache<NotionWorkspace | null> {
  let cache = connectionCaches.get(slot)
  if (!cache) {
    cache = createIntegrationStateFileCache({
      filePath: () => connectionPath(slot),
      readFromDisk: () => readConnectionFromDisk(slot)
    })
    connectionCaches.set(slot, cache)
  }
  return cache
}

const tokenFileCache = createIntegrationTokenFileCache({
  service: 'Notion',
  filePath: tokenPath
})

async function readConnectionFromDisk(slot: NotionSlot): Promise<NotionWorkspace | null> {
  try {
    const parsed: Partial<NotionWorkspace> = JSON.parse(
      await readFile(connectionPath(slot), 'utf-8')
    )
    if (typeof parsed.botId !== 'string' || !parsed.botId) {
      return null
    }
    return {
      botId: parsed.botId,
      botName: typeof parsed.botName === 'string' ? parsed.botName : null,
      workspaceName: typeof parsed.workspaceName === 'string' ? parsed.workspaceName : null
    }
  } catch {
    return null
  }
}

/** Serializes connect and disconnect so metadata and token never come from different writes. */
function inConnectionOrder<T>(slot: NotionSlot, run: () => Promise<T>): Promise<T> {
  return inCredentialFileOrder(`${connectionPath(slot)}.registry`, run)
}

export async function saveNotionConnection(
  workspace: NotionWorkspace,
  token: string,
  slot: NotionSlot = SHARED_SLOT
): Promise<void> {
  await inConnectionOrder(slot, async () => {
    await makeSlotDir(slot)
    await inCredentialFileOrder(`${tokenPath(slot)}.mutation`, async () => {
      await writeEncryptedCredential('Notion', tokenPath(slot), token)
      tokenFileCache.forget(slot)
    })
    await replaceCredentialMetadataFile(connectionPath(slot), JSON.stringify(workspace, null, 2))
    connectionCacheFor(slot).invalidate()
  })
}

export async function deleteNotionConnection(slot: NotionSlot = SHARED_SLOT): Promise<void> {
  await inConnectionOrder(slot, async () => {
    await inCredentialFileOrder(`${tokenPath(slot)}.mutation`, async () => {
      tokenFileCache.forget(slot)
      await unlink(tokenPath(slot)).catch(ignoreMissing)
    })
    await unlink(connectionPath(slot)).catch(ignoreMissing)
    connectionCacheFor(slot).invalidate()
  })
}

/** Copies the shared connection as sealed bytes, then checks that the copy opens. Throws if it does not. */
export async function copySharedConnection(slot: NotionSlot): Promise<void> {
  await inConnectionOrder(SHARED_SLOT, async () => {
    const workspace = await readConnectionFromDisk(SHARED_SLOT)
    const sealed = await readFile(tokenPath(SHARED_SLOT))
    if (!workspace || sealed.length === 0) {
      throw new Error('The shared Notion connection is incomplete.')
    }
    await inConnectionOrder(slot, async () => {
      await makeSlotDir(slot)
      await inCredentialFileOrder(`${tokenPath(slot)}.mutation`, async () => {
        await writeCredentialFileAtomic(tokenPath(slot), sealed)
        tokenFileCache.forget(slot)
      })
      await replaceCredentialMetadataFile(connectionPath(slot), JSON.stringify(workspace, null, 2))
      connectionCacheFor(slot).invalidate()
      const copied = await readConnectionFromDisk(slot)
      if (
        !(await readFile(tokenPath(slot))).equals(sealed) ||
        !isDeepStrictEqual(copied, workspace) ||
        !(await tokenFileCache.read(slot))
      ) {
        throw new Error('The copied Notion connection could not be read back.')
      }
    })
  })
}

function ignoreMissing(error: NodeJS.ErrnoException): void {
  if (error.code !== 'ENOENT') {
    throw error
  }
}

/** Reads no secret, so status checks never unlock the keychain. */
export async function readNotionConnection(slot: NotionSlot = SHARED_SLOT): Promise<{
  workspace: NotionWorkspace
  credentialError?: string
  credentialProtection: SecretAtRestProtection | null
} | null> {
  const workspace = await connectionCacheFor(slot).get()
  if (!workspace || !(await tokenFileCache.has(slot))) {
    return null
  }
  return {
    workspace,
    credentialError: await tokenFileCache.error(slot),
    credentialProtection: await readCredentialFileProtection(tokenPath(slot))
  }
}

/** Main-process only. Throws CredentialDecryptionError when the stored token cannot be unsealed. */
export async function readNotionToken(slot: NotionSlot = SHARED_SLOT): Promise<string | null> {
  return tokenFileCache.read(slot)
}
