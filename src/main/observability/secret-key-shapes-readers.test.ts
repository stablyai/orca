import { expect, it } from 'vitest'
import { scanBotText } from '#shared/bots/sharing/bot-text-scan'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { containsSecretLike } from '#shared/crash-reporting/contains-secret-like'
import {
  redactSecretLike,
  sanitizeCrashReportString
} from '#shared/crash-reporting/crash-report-redaction'
import { summarizeMcpServer } from '#shared/mcp/configuration/mcp-server-inspection'
import { redactProviderTokens, redactString } from '#shared/observability/redactor'
import { redactCodexCommand } from '../codex/history/rollouts/codex-command-presentation'

// No list has a rule of its own for these, so each case fails once its list stops reading the shared file.
const TELEGRAM = ['123456789', 'aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zCaB3'].join(':')
const SLACK_HOOK = [
  'https://hooks.slack',
  'com/services/T01ABCDEF/B01ABCDEF/aB3dE5gH7jK9mN2pQ4rS6tU8'
].join('.')
// Invented, and joined from parts so no scanner takes them for real. Orca Cloud keeps the same list in its test.
const MIXED = 'aB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zCaB3dE5gH7jK9mN2pQ4rS6tU8vW1xY0zC'
// Radius's opaque gateway OAuth access token: four dot-separated base64url parts, not a JWT.
const RADIUS = [
  'aB3d',
  `${MIXED}aB3d`,
  MIXED.repeat(6).slice(0, 380),
  MIXED.slice(0, 43)
].join('.')
const FLOW_URL = 'https://prod-01.westus.logic.azure.com:443/workflows/0a1b/triggers/manual/invoke'
const POST_EXAMPLES: [string[], string][] = [
  [
    [FLOW_URL, '?sp=%2Frun&sig=', 'aB3dE5gH7jK9%2FmN2pQ4rS6tU8%2BvW1xY0zCaB3dE5gH7%3D'],
    '[webhook URL removed]'
  ],
  [[FLOW_URL, '?sig=', MIXED.slice(0, 43)], '[webhook URL removed]'],
  [
    ['ghs_', '123456_eyJFAKEheader1234.eyJFAKEpayload5678.', MIXED.slice(0, 20)],
    '[GitHub token removed]'
  ],
  [['glpat-', MIXED.slice(0, 20), '.01.ab3def7'], '[login token removed]'],
  [['xoxe.', 'xoxp-1-', MIXED.slice(0, 36)], '[Slack token removed]'],
  [['ya29.', 'c.', MIXED.slice(0, 60)], '[login token removed]'],
  [['1//', '0', MIXED.slice(0, 60)], '[login token removed]'],
  [
    ['MTExMjIyMzMzMTExMjIyMzMz', '.AbCdEf.', 'aZcRbtyJuUqLmNwxSokPmVaYtBr'],
    '[login token removed]'
  ],
  [['hf_', 'aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgH'], '[login token removed]'],
  [['xai-', 'aB3c'.repeat(20), '_backup.txt'], '[API key removed]_backup.txt'],
  [['lin_api_', 'aB3c'.repeat(10), '-backup.json'], '[API key removed]-backup.json'],
  [['bot.token:', '123456789:', MIXED.slice(0, 35)], 'bot.token:[login token removed]'],
  [['telegram.bot:', '123456789:', MIXED.slice(0, 35)], 'telegram.bot:[login token removed]'],
  [['bots.txt:1:', '123456789:', MIXED.slice(0, 35)], 'bots.txt:1:[login token removed]'],
  [['Bearer ', 'ya29.', MIXED.slice(0, 60), '.rest'], 'Bearer [login token removed]']
]
const LEFT_ALONE = [
  'arn:aws:sns:us-east-1:123456789012:ProductionBillingAlertsNotification',
  'arn:aws:iam::123456789012:ProductionBillingAlertsNotification',
  'git show 1234567:UpdateConnectorConfigurationDialog.tsx',
  'src/app/main.ts:12345:computeEffectiveNormalizedWindowMs',
  'x = 1//computeEffectiveNormalizedWindowDurationMs',
  'https://github.com/stablyai/orca/commit/98b76d82dcf84a1c01790749691b405fb48039ac'
]

const secretIn = (text: string) => scanBotText(text).some(({ kind }) => kind === 'secret')

it.each<[string, (text: string) => string]>([
  ['a shared or imported bot', (text) => (secretIn(text) ? '' : text)],
  ['logs', (text) => redactString(text)],
  ['setup prompts and commit errors', redactProviderTokens],
  ['posts in chat apps', redactPostText],
  ['crash reports and memory', redactSecretLike],
  ['the check before memory is saved', (text) => (containsSecretLike(text) ? '' : text)],
  [
    'MCP settings',
    (text) => JSON.stringify(summarizeMcpServer('x', { command: 'x', env: { X: text } }))
  ],
  ['shown Codex commands', redactCodexCommand]
])('finds keys of the shared list in %s', (_list, shown) => {
  for (const key of [TELEGRAM, SLACK_HOOK, RADIUS]) {
    for (const before of [' ', '\\n', '\\u0022', '%2F', '%252F']) {
      const text = shown(`echo${before}${key} done`)
      expect(text).not.toContain(key.slice(-20))
      expect(text).not.toContain(key.slice(-35, -20))
    }
  }
})

it('leaves ids and placeholders in a post as they are', () => {
  const uuid = '0a1b2c3d-4e5f-4789-8a1b-2c3d4e5f6789'
  const post = [
    `slack:T01ABCDEF:C01ABCDEF::1798553214.123456 orca_session_id:${uuid} 1798553214:${uuid}`,
    `sha256:${'0a1b2c3d4e5f6789'.repeat(4)} discord:123456789012345678`,
    `123456789:${'x'.repeat(35)} https://hooks.slack.com/services/T00000000/B00000000/${'X'.repeat(24)}`
  ].join('\n')
  expect(redactPostText(post)).toBe(post)
})

it('hides the example keys whole and leaves ordinary text', () => {
  for (const [parts, shown] of POST_EXAMPLES) {
    expect(redactPostText(`See ${parts.join('')} now`)).toBe(`See ${shown} now`)
  }
  expect(LEFT_ALONE.map((text) => redactPostText(text))).toEqual(LEFT_ALONE)
})

it('holds a share back for a key with text joined on, but not for ordinary text', () => {
  expect(POST_EXAMPLES.filter(([parts]) => !secretIn(parts.join('')))).toEqual([])
  expect(LEFT_ALONE.filter(secretIn)).toEqual([])
})

it('takes a Bearer value whole when a key is only part of it', () => {
  const value = `pre-${['AKIA', '0123456789ABCDEF'].join('')}-secretTail99`
  expect(redactCodexCommand(`-H "Authorization: Bearer ${value}"`)).not.toContain('secretTail99')
  expect(redactString(`Bearer ya29.${MIXED}.secretTail99`)).not.toContain('secretTail99')
})

const BEARER_READERS: ((text: string) => string)[] = [
  (text) => redactString(text, 'server'),
  redactProviderTokens,
  redactPostText,
  sanitizeCrashReportString,
  redactCodexCommand
]

it('hides a Bearer value right after an escape, also behind a path or a label', () => {
  const value = ['demo42', 'madeUp', 'secretTail99'].join('-')
  for (const before of ['\\n', '\\u0022', '%22', '%252F', '/srv/app/x.txt\\n', 'token=%22']) {
    for (const space of [' ', '%20', '+', '%2520', '\\u0020', '%20ab%2Fcd%2B']) {
      const text = `at ${before}Bearer${space}${value}`
      for (const shown of BEARER_READERS) {
        expect(shown(text)).not.toContain('secretTail99')
      }
      expect(containsSecretLike(text)).toBe(true)
    }
  }
})

it('shows no more of what surrounds a Bearer value after an escape', () => {
  const value = ['Demo42', 'madeUp', 'Value9x8'].join('-')
  for (const text of [
    `\\nBearer ${value}-password= secretTail99`,
    `\\nBearer ${value}-file:///srv/secretTail99`,
    `\\nBearer ${value}+/Users/ada SecretTail99/x`,
    `C:\\Users\\ada%20Bearer ${value} SecretTail99\\x`
  ]) {
    expect(redactString(text, 'server')).not.toMatch(/secretTail99/i)
    expect(sanitizeCrashReportString(text)).not.toMatch(/secretTail99/i)
  }
})

it('leaves what is joined on to a Bearer value after an encoded space to the next pass', () => {
  const value = ['Demo42', 'madeUp', 'Value9x8'].join('-')
  for (const text of [
    `Bearer%20${value}-password: secretTail99`,
    `Bearer+${value}-C:/secretTail99`,
    `Bearer%20${value}-/Users/ada SecretTail99/x`
  ]) {
    for (const first of [redactProviderTokens, redactSecretLike]) {
      expect(redactString(first(text), 'server')).not.toMatch(/secretTail99/i)
    }
  }
})

it('shows no more of what directly follows a key after an escape', () => {
  const npm = ['npm', MIXED.slice(0, 36)].join('_')
  const openai = ['sk', 'proj', `${MIXED.slice(0, 40)}secretTail99`].join('-')
  for (const next of [openai, 'password=secretTail99', 'https://me:secretTail99@example.com']) {
    expect(redactString(`log\\n${npm}${next}`)).not.toContain('secretTail99')
  }
})

it('hides the password of a URL whose user holds a key after an escape', () => {
  const npm = ['npm', MIXED.slice(0, 36)].join('_')
  for (const user of [`%20${npm}`, `a%20${npm}`, `%20${npm}%20`, `%20${npm}%20${npm}`]) {
    const shown = redactString(`redis://${user}:secretTail99@cache`)
    expect(shown).toBe('redis://[redacted]@cache')
    expect(redactString(shown)).toBe(shown)
  }
})
