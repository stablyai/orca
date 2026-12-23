import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { redactSecrets, scrubDeep, scrubText } from './redaction'

// Assembled at runtime so no token-shaped literal sits in the repository.
const tail = 'aB3'.repeat(12)
const blob = 'q7Rk2ZpX9mLw4TfB8sVn3HdY6cJg5QaE1uNx0KtC'
const TOKENS = [
  `ghp_${tail}`,
  `gho_${tail}`,
  `ghs_${tail}`,
  `github_pat_${tail}`,
  `sk-ant-api03-${tail}`,
  `sk-proj-${tail}`,
  `sk_live_${tail}`,
  `xoxb-123456789012-${tail}`,
  `xoxp-${tail}`,
  `AKIA${'A1'.repeat(8)}`,
  `npm_${tail}`,
  `eyJ${tail}.${tail}.${tail}`,
  `-----BEGIN OPENSSH PRIVATE KEY-----\n${blob}\n-----END OPENSSH PRIVATE KEY-----`,
  blob,
  `${blob}/${blob}==`
]

const LABELLED = [
  ['PGPASSWORD=hunter2 psql', 'PGPASSWORD=[redacted] psql'],
  ['password=correcthorse', 'password=[redacted]'],
  ['{"api_key": "hunter2"}', '{"api_key": "[redacted]"}'],
  ['{\\"api_key\\": \\"hunter2\\"}', '{\\"api_key\\": \\"[redacted]\\"}'],
  ['db_password: hunter2', 'db_password: [redacted]'],
  ['secret: "two words"', 'secret: "[redacted]"'],
  ['STRIPE_KEY=plainvalue', 'STRIPE_KEY=[redacted]'],
  ['login --token abc123def', 'login --token [redacted]'],
  ['https://x.test/a?access_token=abc123&b=1', 'https://x.test/a?access_token=[redacted]&b=1'],
  ['postgres://reader:hunter2@db.local/app', 'postgres://[redacted]@db.local/app'],
  ['Authorization: Bearer abc.def-123', 'Authorization: Bearer [redacted]'],
  ['Authorization: Basic YWJjOmRlZg==', 'Authorization: Basic [redacted]']
]

const KEPT = [
  '3fcf502571b9c0d1e2f3a4b5c6d7e8f901234567',
  'Merge 3FCF502571B9C0D1E2F3A4B5C6D7E8F901234567 into main',
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  '527079b0-5494-4530-9f1e-0a1b2c3d4e5f',
  'integrity: sha512-6OzddxPio9UiWTCemp4N8cYLV2ZN1ncRnV1cVGtve7dhPOtRkleRyx32GQCYSwDYgaHU3USMm84tNsvKzRCa1Q==',
  'SHA256:uNiVztksCsDhcc0u9e8BrDxqGYqvhRkVn2f4T8a1b2c',
  'h1:q7Rk2ZpX9mLw4TfB8sVn3HdY6cJg5QaE1uNx0KtCabc=',
  'https://github.com/acme/robot-arm/pull/537',
  'https://docs.google.com/document/d/1q7Rk2ZpX9mLw4TfB8sVn3HdY6cJg5QaE1uNx0KtC/edit',
  'git@github.com:acme/robot-arm.git',
  'ssh://git@github.com/acme/robot-arm.git',
  '/Users/sam/Projects/RobotArm2/src/components/QuiboShellContent3/QuiboShellHeader.tsx',
  'C:\\Users\\Sam\\AppData\\Local\\Temp\\Quibo-2026-12-23\\QuiboFactoryWorkerReport2.json',
  'node_modules/.pnpm/@scope+package-name@1.2.3_react@19.0.0/node_modules/Package2Name/dist/Index.js',
  'createOrganisationSecretDeliveryServiceForProject2AndEnvironment3',
  'task-runner-in-review-with-a-very-long-kebab-case-name-2',
  'sk-loading-indicator-wrapper-element',
  'type Props = { token: string; secret: boolean }',
  'const token = await readToken()',
  'export GH_TOKEN=$(gh auth token)',
  'Use token: ${API_TOKEN}',
  'used input_tokens: 12345, output_tokens=678',
  'TOKEN_FILE=/run/secrets/engine',
  'Password: required. The token was refreshed.',
  'cache_key: node-24-abc123',
  'VERDICT 0a1b2c3d4e5f: PASS',
  'quibo/ticket-12-0a1b2c3d'
]

describe('redaction', () => {
  it.each(TOKENS)('removes a secret by its shape %#', (secret) => {
    for (const [before, after] of [
      ['before ', ' after'],
      ['"', '"'],
      ['x=', '']
    ]) {
      expect(redactSecrets(before + secret + after)).toBe(`${before}[redacted]${after}`)
    }
  })

  it.each(LABELLED)('removes a value by its label: %s', (text, expected) => {
    expect(redactSecrets(text)).toBe(expected)
    expect(redactSecrets(expected)).toBe(expected)
  })

  it.each(KEPT)('leaves %s alone', (text) => {
    expect(redactSecrets(text)).toBe(text)
  })

  it('removes random base64 of any content', () => {
    const missed = Array.from({ length: 500 }, () => randomBytes(48).toString('base64')).filter(
      (text) => redactSecrets(text) !== '[redacted]'
    )
    expect(missed.length).toBeLessThanOrEqual(5)
  })

  it('redacts before it cuts, and reaches every string of a record', () => {
    expect(scrubText(`${'x '.repeat(5)}ghp_${tail}`, 20)).not.toContain('ghp_')
    const record = { a: [{ text: `ghp_${tail}` }], n: 1, none: null }
    expect(scrubDeep(record)).toEqual({ a: [{ text: '[redacted]' }], n: 1, none: null })
  })

  // A pattern that backtracks runs into the test's own time limit.
  it('stays fast on large text without spaces', () => {
    for (const unit of [
      'a',
      'token',
      'secret_',
      'sk-',
      '-----BEGIN A-----',
      'a.',
      'eyJa.',
      '\\"'
    ]) {
      expect(redactSecrets(unit.repeat(200_000 / unit.length))).not.toBe('')
    }
  })
})
