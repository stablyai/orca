import { expect, it } from 'vitest'
import { scanBotText } from '#shared/bots/sharing/bot-text-scan'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import {
  containsSecretLike,
  redactSecretLike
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
  for (const key of [TELEGRAM, SLACK_HOOK]) {
    expect(shown(`echo ${key} done`)).not.toContain(key.slice(-20))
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
