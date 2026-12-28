import { describe, expect, it } from 'vitest'
import { codexCommandPresentation, redactCodexCommand } from './codex-command-presentation'

// Invented at runtime so secret scanners never flag fixtures as live keys.
const PROJ_KEY = ['sk', 'proj', 'AbCdEfGhIjKlMnOpQrSt_012345-6789'].join('-')
const ANT_KEY = ['sk', 'ant', 'api03', 'AbCdEfGhIjKlMnOpQrSt_012345-6789'].join('-')
const SVCACCT_KEY = ['sk', 'svcacct', 'AbCdEfGhIjKlMnOpQrSt_012345-6789'].join('-')
const ADMIN_KEY = ['sk', 'admin', 'AbCdEfGhIjKlMnOpQrSt_012345-6789'].join('-')
const LEGACY_KEY = ['sk', 'AbCdEfGhIjKlMnOpQrSt0123456789'].join('-')

describe('redactCodexCommand', () => {
  it.each([
    [
      'OpenAI project key',
      `OPENAI_API_KEY=${PROJ_KEY} node run.js`,
      'OPENAI_API_KEY=[REDACTED_SECRET] node run.js'
    ],
    [
      'Anthropic key',
      `ANTHROPIC_API_KEY=${ANT_KEY} node run.js`,
      'ANTHROPIC_API_KEY=[REDACTED_SECRET] node run.js'
    ],
    [
      'OpenAI service account key',
      `curl -u ${SVCACCT_KEY}: https://api.openai.com`,
      'curl -u [REDACTED_SECRET]: https://api.openai.com'
    ],
    ['OpenAI admin key', `echo "${ADMIN_KEY}"`, 'echo "[REDACTED_SECRET]"'],
    ['legacy sk key', `echo ${LEGACY_KEY}`, 'echo [REDACTED_SECRET]']
  ])('redacts %s in command text', (_label, input, expected) => {
    expect(redactCodexCommand(input)).toBe(expected)
  })

  it('leaves non-key words containing sk- untouched', () => {
    for (const safe of [
      'cat disk-project-management-tool-2026.md',
      'echo my-sk-proj-not-a-standalone-token-12345',
      'echo sk-proj-short'
    ]) {
      expect(redactCodexCommand(safe)).toBe(safe)
    }
  })

  it('redacts modern provider keys in formatted argv presentation', () => {
    expect(
      codexCommandPresentation(['env', `OPENAI_API_KEY=${PROJ_KEY}`, 'node', 'index.js'])
    ).toBe("env 'OPENAI_API_KEY=[REDACTED_SECRET]' node index.js")
  })
})
