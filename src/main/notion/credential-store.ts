import { mkdir, readFile, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { NotionWorkspace } from '../../shared/notion/notion-types'
import type { SecretAtRestProtection } from '../../shared/secure-storage/secret-at-rest-protection'
import {
  inCredentialFileOrder,
  replaceCredentialMetadataFile
} from '../credentials/credential-file-io'
import { readCredentialFileProtection } from '../credentials/credential-file-protection'
import {
  CredentialDecryptionError,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import { rekeyLegacyOrcaCredential } from '../credentials/legacy-orca-safe-storage'
import { createIntegrationStateFileCache } from '../credentials/integration-state-file-cache'
import { createIntegrationTokenFileCache } from '../credentials/integration-token-file-cache'

// One internal integration token serves one workspace, so there is a single slot.
const TOKEN_ID = 'workspace'

function getOrcaDir(): string {
  return join(homedir(), '.orca')
}

function getConnectionPath(): string {
  return join(getOrcaDir(), 'notion-connection.json')
}

function getTokenPath(): string {
  return join(getOrcaDir(), 'notion-token.enc')
}

const connectionCache = createIntegrationStateFileCache({
  filePath: getConnectionPath,
  readFromDisk: readConnectionFromDisk
})
const tokenFileCache = createIntegrationTokenFileCache({
  service: 'Notion',
  filePath: getTokenPath
})

async function readConnectionFromDisk(): Promise<NotionWorkspace | null> {
  try {
    const parsed: Partial<NotionWorkspace> = JSON.parse(
      await readFile(getConnectionPath(), 'utf-8')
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
function inConnectionOrder<T>(run: () => Promise<T>): Promise<T> {
  return inCredentialFileOrder(`${getConnectionPath()}.registry`, run)
}

export async function saveNotionConnection(
  workspace: NotionWorkspace,
  token: string
): Promise<void> {
  await inConnectionOrder(async () => {
    await mkdir(getOrcaDir(), { recursive: true })
    await inCredentialFileOrder(`${getTokenPath()}.mutation`, async () => {
      await writeEncryptedCredential('Notion', getTokenPath(), token)
      tokenFileCache.forget(TOKEN_ID)
    })
    await replaceCredentialMetadataFile(getConnectionPath(), JSON.stringify(workspace, null, 2))
    connectionCache.invalidate()
  })
}

export async function deleteNotionConnection(): Promise<void> {
  await inConnectionOrder(async () => {
    await inCredentialFileOrder(`${getTokenPath()}.mutation`, async () => {
      tokenFileCache.forget(TOKEN_ID)
      await unlink(getTokenPath()).catch(ignoreMissing)
    })
    await unlink(getConnectionPath()).catch(ignoreMissing)
    connectionCache.invalidate()
  })
}

function ignoreMissing(error: NodeJS.ErrnoException): void {
  if (error.code !== 'ENOENT') {
    throw error
  }
}

/** Reads no secret, so status checks never unlock the keychain. */
export async function readNotionConnection(): Promise<{
  workspace: NotionWorkspace
  credentialError?: string
  credentialProtection: SecretAtRestProtection | null
} | null> {
  const workspace = await connectionCache.get()
  if (!workspace || !(await tokenFileCache.has(TOKEN_ID))) {
    return null
  }
  return {
    workspace,
    credentialError: await tokenFileCache.error(TOKEN_ID),
    credentialProtection: await readCredentialFileProtection(getTokenPath())
  }
}

/** Main-process only. Throws CredentialDecryptionError when the stored token cannot be unsealed. */
export async function readNotionToken(): Promise<string | null> {
  try {
    return await tokenFileCache.read(TOKEN_ID)
  } catch (error) {
    // A token saved before #340 is sealed under the old app name's keychain key; re-seal it once.
    if (!(error instanceof CredentialDecryptionError)) {
      throw error
    }
    const rekeyed = await inCredentialFileOrder(`${getTokenPath()}.mutation`, () =>
      rekeyLegacyOrcaCredential('Notion', getTokenPath())
    )
    if (!rekeyed) {
      throw error
    }
    tokenFileCache.forget(TOKEN_ID)
    return tokenFileCache.read(TOKEN_ID)
  }
}
