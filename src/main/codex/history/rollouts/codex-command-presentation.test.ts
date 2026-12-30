import { describe, expect, it } from 'vitest'
import { redactCodexCommand } from './codex-command-presentation'

// Invented at runtime so secret scanners never flag fixtures as live keys.
const PAYLOAD = 'AbCdEfGhIjKlMnOpQrSt_012345-6789'
const LEGACY_KEY = ['sk', 'AbCdEfGhIjKlMnOpQrSt0123456789'].join('-')

describe('redactCodexCommand', () => {
  it.each(['proj', 'ant-api03', 'svcacct', 'admin'])('redacts sk-%s keys whole', (kind) => {
    const key = ['sk', kind, PAYLOAD].join('-')
    expect(redactCodexCommand(`OPENAI_API_KEY="${key}" node run.js`)).toBe(
      'OPENAI_API_KEY="[REDACTED_SECRET]" node run.js'
    )
  })

  it.each(['echo ', 'curl -u', 'echo my-'])('redacts legacy keys right after %j', (before) => {
    expect(redactCodexCommand(`${before}${LEGACY_KEY}`)).toBe(`${before}[REDACTED_SECRET]`)
  })

  it.each(['AKIA', 'ASIA'])('redacts %s AWS access key IDs', (prefix) => {
    const key = [prefix, '0123456789ABCDEF'].join('')
    expect(redactCodexCommand(`AWS_ACCESS_KEY_ID=${key} aws s3 ls`)).toBe(
      'AWS_ACCESS_KEY_ID=[REDACTED_SECRET] aws s3 ls'
    )
    expect(redactCodexCommand(`echo MY${key}`)).toBe(`echo MY${key}`)
    expect(redactCodexCommand(`echo ${key}X`)).toBe(`echo ${key}X`)
  })

  it('redacts GitHub personal access tokens without touching lookalikes', () => {
    const classic = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_')
    const fineGrained = ['github', 'pat', '11ABCDEFG0123456789', 'examplevalue'].join('_')
    expect(redactCodexCommand(`GITHUB_TOKEN=${classic} gh pr list`)).toBe(
      'GITHUB_TOKEN=[REDACTED_SECRET] gh pr list'
    )
    expect(redactCodexCommand(`git clone https://${classic}@github.com/org/repo.git`)).toBe(
      'git clone https://[REDACTED_SECRET]@github.com/org/repo.git'
    )
    expect(redactCodexCommand(`GH_TOKEN=${fineGrained} gh api /user`)).toBe(
      'GH_TOKEN=[REDACTED_SECRET] gh api /user'
    )
    expect(redactCodexCommand(`echo my${classic}`)).toBe(`echo my${classic}`)
    expect(redactCodexCommand('echo ghp_short123 github_pat_short')).toBe(
      'echo ghp_short123 github_pat_short'
    )
  })

  it.each(['cat disk-project-management-tool-2026.md', 'echo sk-proj-short'])(
    'leaves %j as written',
    (command) => {
      expect(redactCodexCommand(command)).toBe(command)
    }
  )
})
