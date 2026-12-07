import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FILE_PROTECTION_RULES,
  evaluateFileProtectionPath,
  extractDotenvSecretValues,
  normalizeAgentSecretShieldConfig
} from './file-protection-rules'
import { evaluateAgentToolFileAccess } from './file-protection-tool-guard'

describe('file-protection-rules', () => {
  it('enforces precedence: allow > hard > soft-scrub', () => {
    expect(
      evaluateFileProtectionPath('apps/api/.env.example', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('allow')
    expect(
      evaluateFileProtectionPath('apps/api/.env.production', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('hard')
    expect(evaluateFileProtectionPath('apps/api/.env', DEFAULT_FILE_PROTECTION_RULES)?.mode).toBe(
      'soft-scrub'
    )
    expect(
      evaluateFileProtectionPath('apps/api/.env.local', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('soft-scrub')
    expect(
      evaluateFileProtectionPath('apps/api/.env-staging', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('soft-scrub')
    expect(
      evaluateFileProtectionPath('config/my-secrets.json', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('hard')
    expect(
      evaluateFileProtectionPath('certs/server.pem', DEFAULT_FILE_PROTECTION_RULES)?.mode
    ).toBe('hard')
    expect(
      evaluateFileProtectionPath('src/app.module.ts', DEFAULT_FILE_PROTECTION_RULES)
    ).toBeNull()
  })

  it('blocks direct AI file tool reads and shell reads on protected files while allowing dev/test commands', () => {
    const readEnv = evaluateAgentToolFileAccess(
      'Read',
      { file_path: '/repo/apps/api/.env' },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(readEnv.allowed).toBe(false)
    if (!readEnv.allowed) {
      expect(readEnv.mode).toBe('soft-scrub')
    }

    const readExample = evaluateAgentToolFileAccess(
      'Read',
      { file_path: '/repo/apps/api/.env.example' },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(readExample.allowed).toBe(true)

    const catEnv = evaluateAgentToolFileAccess(
      'Bash',
      { command: 'cat apps/api/.env | grep STRIPE' },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(catEnv.allowed).toBe(false)

    const nodeReadEnv = evaluateAgentToolFileAccess(
      'Bash',
      { command: "node -e \"console.log(fs.readFileSync('.env', 'utf8'))\"" },
      DEFAULT_FILE_PROTECTION_RULES
    )
    expect(nodeReadEnv.allowed).toBe(false)

    // Normal app/test/service commands must keep working unobstructed in Soft + Scrub mode.
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'npm run start:dev' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(true)
    expect(
      evaluateAgentToolFileAccess(
        'Bash',
        { command: 'pnpm test:e2e --maxWorkers=2' },
        DEFAULT_FILE_PROTECTION_RULES
      ).allowed
    ).toBe(true)
  })

  it('extracts secret-like values from .env while ignoring booleans, ports, and localhost URLs', () => {
    const content = [
      '# comment',
      'PORT=3000',
      'NODE_ENV=development',
      'DEBUG=true',
      'API_URL=http://localhost:3000/api',
      'STRIPE_SECRET_KEY="sk_live_998877665544332211"',
      "export DATABASE_URL='postgres://user:supersecretpass@prod.db:5432/app'",
      'SHORT=abc'
    ].join('\n')

    expect(extractDotenvSecretValues(content)).toEqual([
      'sk_live_998877665544332211',
      'postgres://user:supersecretpass@prod.db:5432/app'
    ])
  })

  it('migrates v1 shield-settings cleanly with isolatePid off by default', () => {
    const migrated = normalizeAgentSecretShieldConfig({ version: 1, enabled: true })
    expect(migrated.enabled).toBe(true)
    expect(migrated.softScrubEnabled).toBe(true)
    expect(migrated.isolatePid).toBe(false)
    expect(migrated.fileRules.length).toBeGreaterThan(0)
  })
})
