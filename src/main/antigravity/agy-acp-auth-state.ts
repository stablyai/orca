// agy persists an ACP `authenticate` method in cache/acp-auth-state.json and every later session on
// its home reuses it, so a key or Agent Platform choice outlives a switch back to Google (#56912).

import { lstat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import * as auth from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { parseJsonWithoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { agyHomeCanAuthWithoutGoogleLogin } from './agy-non-google-auth'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { assertAntigravityChatAuthPublished } from './antigravity-chat-auth-publication'

const ACP_AUTH_STATE_MAX_BYTES = 4096
const OVERRIDE_METHOD_IDS = new Set(['gemini-api-key', 'agent-platform'])

async function readPersistedMethodId(filePath: string): Promise<unknown> {
  const opened = await openLocalRegularFile(filePath)
  try {
    const buffer = await readLocalFileBounded(
      opened.handle,
      ACP_AUTH_STATE_MAX_BYTES,
      opened.stats.size
    )
    const parsed: unknown = parseJsonWithoutByteOrderMark(buffer.toString('utf8'))
    return typeof parsed === 'object' && parsed !== null && 'methodId' in parsed
      ? parsed.methodId
      : undefined
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

/** Removes `filePath` when it persists a key or Agent Platform ACP auth override. */
export async function clearStaleAgyOverrideAuthStateAt(filePath: string): Promise<void> {
  const methodId = await lstat(filePath)
    .then((stats) => (stats.isFile() ? readPersistedMethodId(filePath) : undefined))
    .catch(() => undefined)
  if (typeof methodId !== 'string' || !OVERRIDE_METHOD_IDS.has(methodId)) {
    return
  }
  await unlink(filePath).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.warn('[antigravity] stale ACP auth state was not cleared:', error)
    }
  })
}

/** Drops a persisted key or Agent Platform method so a Google chat on agy's home uses its login. */
export async function clearStaleAgyOverrideAuthState(
  env: Readonly<Record<string, string>>,
  config: AntigravityChatAuthConfig | undefined,
  envToDelete?: readonly string[]
): Promise<void> {
  let method
  try {
    assertAntigravityChatAuthPublished(config)
    method = auth.resolveAntigravityChatAuthConfig(config).method
  } catch {
    return
  }
  if (method !== 'oauth-personal' && method !== 'oauth-business') {
    return
  }
  const childEnv = resolveProviderChildEnv({ env, envToDelete }, process.env)
  const homePath = antigravityUserHome(childEnv)
  // A gateway, settings.json provider or ADC may be what serves these chats (#56371).
  if (method === 'oauth-personal' && (await agyHomeCanAuthWithoutGoogleLogin(homePath, childEnv))) {
    return
  }
  await clearStaleAgyOverrideAuthStateAt(
    join(homePath, '.gemini', 'antigravity-cli', 'cache', 'acp-auth-state.json')
  )
}
