import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  hasStoredCodexCredential,
  readStoredCodexCredentialState
} from './managed-codex-auth-readiness'

describe('readStoredCodexCredentialState', () => {
  const dirs: string[] = []

  function writeAuth(contents: Record<string, unknown>): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-codex-auth-readiness-'))
    dirs.push(dir)
    const authPath = join(dir, 'auth.json')
    writeFileSync(authPath, JSON.stringify(contents), 'utf8')
    return authPath
  }

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('recognizes declared bedrockAccessKeys credentials when required keys are present', () => {
    const authPath = writeAuth({
      auth_mode: 'bedrockAccessKeys',
      OPENAI_API_KEY: null,
      bedrock_access_keys: {
        access_key_id: 'AKIAEXAMPLE123456',
        secret_access_key: 'secret-example-value'
      }
    })

    expect(readStoredCodexCredentialState(authPath)).toBe('present')
    expect(hasStoredCodexCredential(authPath)).toBe(true)
  })

  it('recognizes undeclared bedrock_access_keys alongside a null OPENAI_API_KEY', () => {
    const authPath = writeAuth({
      OPENAI_API_KEY: null,
      bedrock_access_keys: {
        access_key_id: 'AKIAEXAMPLE123456',
        secret_access_key: 'secret-example-value',
        session_token: 'session-token-example'
      }
    })

    expect(readStoredCodexCredentialState(authPath)).toBe('present')
    expect(hasStoredCodexCredential(authPath)).toBe(true)
  })

  it('reports no-credential when bedrockAccessKeys mode has missing or null keys', () => {
    const missingKeysPath = writeAuth({
      auth_mode: 'bedrockAccessKeys',
      OPENAI_API_KEY: null
    })
    const nullKeysPath = writeAuth({
      OPENAI_API_KEY: null,
      bedrock_access_keys: null
    })

    expect(readStoredCodexCredentialState(missingKeysPath)).toBe('no-credential')
    expect(hasStoredCodexCredential(missingKeysPath)).toBe(false)
    expect(readStoredCodexCredentialState(nullKeysPath)).toBe('no-credential')
    expect(hasStoredCodexCredential(nullKeysPath)).toBe(false)
  })

  it('reports incomplete when bedrock_access_keys is missing a required key', () => {
    const declaredIncompletePath = writeAuth({
      auth_mode: 'bedrockAccessKeys',
      OPENAI_API_KEY: null,
      bedrock_access_keys: {
        access_key_id: 'AKIAEXAMPLE123456',
        secret_access_key: ''
      }
    })
    const undeclaredIncompletePath = writeAuth({
      bedrock_access_keys: {
        access_key_id: 'AKIAEXAMPLE123456'
      }
    })

    expect(readStoredCodexCredentialState(declaredIncompletePath)).toBe('incomplete')
    expect(hasStoredCodexCredential(declaredIncompletePath)).toBe(false)
    expect(readStoredCodexCredentialState(undeclaredIncompletePath)).toBe('incomplete')
    expect(hasStoredCodexCredential(undeclaredIncompletePath)).toBe(false)
  })
})
