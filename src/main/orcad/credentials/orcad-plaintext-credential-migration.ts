// Seal legacy integration credentials after key loading; gh/glab own their tokens separately.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SecretStore } from '../../../shared/secure-storage/secret-store'
import { classifyUnenvelopedCredential } from '../../../shared/secure-storage/secret-at-rest-protection'
import {
  hardenExistingSecureFile,
  writeSecureFile
} from '../../../shared/secure-storage/secure-file'
import { errorMessage } from '../../../shared/errors/error-message'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import {
  getWorkspaceTokenDir,
  getWorkspaceTokenPath,
  LEGACY_WORKSPACE_ID
} from '../../linear/accounts/linear-credential-paths'
import { getTokenDir as getJiraTokenDir } from '../../jira/site-credential-store'
import { getSecretPath as getBitbucketSecretPath } from '../../bitbucket/credential-store'
import { getOpenAiKeyPath } from '../../speech/openai-api-key-store'
import {
  API_KEY_ENVELOPE_PREFIX,
  getZcodePlanApiKeyPath
} from '../../zcode/zcode-plan-api-key-store'
import { getZcodePlanListPath } from '../../zcode/zcode-plan-list-store'
import { parseZcodePlanListFile, sealPlaintextZcodePlans } from '../../zcode/zcode-plan-list-codec'
import { COOKIE_ENVELOPE_PREFIX, getMiniMaxCookiePath } from '../../minimax/minimax-cookie-store'
import { miniMaxApiKeyEnvelopeFile } from '../../minimax/minimax-api-key-store'
import { deepSeekApiKeyEnvelopeFile } from '../../deepseek/deepseek-api-key-store'
import { openCodeGoApiKeyEnvelopeFile } from '../../opencode/accounts/opencode-go-api-key-store'
import { composioKeyEnvelopeFile } from '../../composio/composio-key-store'
import { openAiCompatibleSpeechProviderEnvelopeFile } from '../../speech/openai-compatible-speech-provider-store'
import { orcaUserDir } from '../../credentials/orca-user-directory'

type PlaintextCredentialTarget = {
  path: string
  envelopePrefix?: string
  zcodePlans?: boolean
  /** Legacy files can contain bare credentials without an envelope. */
  raw?: boolean
}

type PlaintextCredentialMigrationResult = { sealed: number; failed: number }

function encFilesIn(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.enc'))
      .map((name) => join(dir, name))
  } catch {
    return []
  }
}

/** Keep credentials outside disposable ORCA_USER_DATA roots. */
export function orcadCredentialRoot(): string {
  return orcaUserDir()
}

function listPlaintextCredentialTargets(): PlaintextCredentialTarget[] {
  return [
    { path: getWorkspaceTokenPath(LEGACY_WORKSPACE_ID), raw: true },
    ...encFilesIn(getWorkspaceTokenDir()).map((path) => ({ path, raw: true })),
    ...encFilesIn(getJiraTokenDir()).map((path) => ({ path, raw: true })),
    { path: getBitbucketSecretPath(), raw: true },
    { path: getOpenAiKeyPath(), raw: true },
    { path: getMiniMaxCookiePath(), envelopePrefix: COOKIE_ENVELOPE_PREFIX, raw: true },
    { path: getZcodePlanApiKeyPath(), envelopePrefix: API_KEY_ENVELOPE_PREFIX },
    { path: getZcodePlanListPath(), zcodePlans: true },
    miniMaxApiKeyEnvelopeFile(),
    deepSeekApiKeyEnvelopeFile(),
    openCodeGoApiKeyEnvelopeFile(),
    composioKeyEnvelopeFile(),
    openAiCompatibleSpeechProviderEnvelopeFile()
  ]
}

async function sealTarget(store: SecretStore, target: PlaintextCredentialTarget): Promise<boolean> {
  const original = readFileSync(target.path)
  // Restrict permissions even when sealing fails.
  hardenExistingSecureFile(target.path)
  const unchanged = (): boolean => readFileSync(target.path).equals(original)
  const text = original.toString('utf8')
  let envelope: string | undefined
  if (target.zcodePlans) {
    const file = parseZcodePlanListFile(text)
    if (!sealPlaintextZcodePlans(file, store)) {
      return false
    }
    envelope = `${JSON.stringify(file, null, 2)}\n`
  } else if (target.envelopePrefix && text.startsWith(target.envelopePrefix)) {
    const plaintextTag = `${target.envelopePrefix}plaintext:`
    if (!text.startsWith(plaintextTag)) {
      return false
    }
    const value = Buffer.from(text.slice(plaintextTag.length), 'base64').toString('utf8')
    if (!value) {
      return false
    }
    const sealed = store.encryptString(value)
    if (store.decryptString(sealed) !== value) {
      throw new Error('sealed value did not read back')
    }
    envelope = `${target.envelopePrefix}encrypted:${sealed.toString('base64')}`
  }
  if (envelope !== undefined) {
    return writeSecureFile(target.path, envelope, { durable: true, shouldPublish: unchanged })
  }
  // Old speech JSON may already wrap a sealed key.
  if (
    !target.raw ||
    original.length === 0 ||
    classifyUnenvelopedCredential(original) !== 'plaintext' ||
    (target.path === getOpenAiKeyPath() && text.trimStart().startsWith('{'))
  ) {
    return false
  }
  const sealed = store.encryptString(text)
  if (store.decryptString(sealed) !== text) {
    throw new Error('sealed value did not read back')
  }
  // Preserve concurrent desktop saves to the shared credential directory.
  const published = await writeCredentialFileAtomic(target.path, sealed, unchanged)
  if (published) {
    hardenExistingSecureFile(target.path)
  }
  return published
}

/** Never log credential contents or replace bytes when sealing fails. */
export async function migratePlaintextCredentials(
  store: SecretStore,
  targets: readonly PlaintextCredentialTarget[] = listPlaintextCredentialTargets(),
  log: (message: string) => void = (message) => console.warn(message)
): Promise<PlaintextCredentialMigrationResult> {
  const result: PlaintextCredentialMigrationResult = { sealed: 0, failed: 0 }
  for (const target of targets) {
    if (!existsSync(target.path)) {
      continue
    }
    try {
      if (await sealTarget(store, target)) {
        result.sealed += 1
      }
    } catch (error) {
      result.failed += 1
      log(`[secrets] could not seal ${target.path}; left unchanged: ${errorMessage(error)}`)
    }
  }
  if (result.sealed > 0) {
    log(
      `[secrets] sealed ${result.sealed} credential file(s) that an older server stored in plaintext`
    )
  }
  return result
}
