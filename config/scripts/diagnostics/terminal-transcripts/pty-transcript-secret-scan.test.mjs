// Pin identifier shapes from live agent transcripts so the commit-time scrub gate cannot leak account IDs.
import { readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  formatFindings,
  redactTranscript,
  scanTranscriptForSecrets
} from './pty-transcript-secret-scan.mjs'

describe('pty transcript secret scan', () => {
  it('finds credentials an agent may echo while signing in', () => {
    const kinds = scanTranscriptForSecrets(
      [
        'token: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP',
        'key: AIzaSyA1234567890abcdefghijklmnopqrstu',
        'refresh: 1//0gLm34XyZabcdefghijklmnopqrstuvwx',
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345'
      ].join('\n')
    ).map((finding) => finding.kind)
    expect(kinds).toEqual(['jwt', 'google-api-key', 'google-refresh-token', 'bearer-token'])
  })

  it('finds the resumable conversation id agy prints on exit', () => {
    const findings = scanTranscriptForSecrets(
      'Resume with -c (or command below):\nagy --conversation=26dc1986-9eec-456a-a534-d93e5c1076c2'
    )
    expect(findings).toHaveLength(1)
    expect(findings[0].kind).toBe('uuid')
  })

  it('finds the home directory of whoever recorded the transcript, not just the scanning user', () => {
    const text = [
      'exec /Users/qzrecorder/.local/bin/claude',
      'cwd: /home/qzrecorder/src',
      'C:\\Users\\qzrecorder\\AppData'
    ].join('\n')
    const findings = scanTranscriptForSecrets(text)
    expect(findings.map((finding) => [finding.kind, finding.match])).toEqual([
      ['home-directory-user', 'qzrecorder'],
      ['home-directory-user', 'qzrecorder'],
      ['home-directory-user', 'qzrecorder']
    ])
    expect(redactTranscript(text).text).toBe(text.replaceAll('qzrecorder', 'xxxxxxxxxx'))
  })

  it('finds a home directory flush against a terminal escape or a file URL host', () => {
    const text = [
      '\x1b[38;2;153;153;153m/Users/qzrecorder/repo\x1b[39m',
      '\x1b[12G/home/qzrecorder/src',
      '\x1b]7;file://qzhost/Users/qzrecorder/repo\x07'
    ].join('\n')
    expect(
      scanTranscriptForSecrets(text).filter((finding) => finding.kind === 'home-directory-user')
    ).toEqual([
      expect.objectContaining({ match: 'qzrecorder' }),
      expect.objectContaining({ match: 'qzrecorder' }),
      expect.objectContaining({ match: 'qzrecorder' })
    ])
  })

  it('accepts placeholder home directories and ignores nested home folders', () => {
    const text = [
      '/Users/xxxxxx/repo /Users/uuuuu/repo /Users/USER1/repo',
      '/home/user/repo /Users/someuser/.codex /Users/Shared/cache',
      '/tmp/a766337ace89/home/config.toml'
    ].join('\n')
    expect(scanTranscriptForSecrets(text)).toEqual([])
  })

  it('redacts a whole recorded home name that contains the scanning user name', () => {
    const userInfo = vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), username: 'qzr' })
    try {
      const text = 'exec /Users/qzrecorder/.local/bin/claude'
      expect(redactTranscript(text).text).toBe('exec /Users/xxxxxxxxxx/.local/bin/claude')
    } finally {
      userInfo.mockRestore()
    }
  })
})

describe('redaction', () => {
  it('leaves the rest of the screen byte-for-byte untouched', () => {
    const text = 'line one\nuser@corp.io\nline three'
    expect(redactTranscript(text).text).toBe('line one\nXXXXXXXXXXXX\nline three')
  })
})

describe('committed transcripts', () => {
  // Enforce in CI: recorder warnings can be skipped, while committed transcripts persist.
  const fixtureDir = join(
    import.meta.dirname,
    '../../..',
    '..',
    'src',
    'main',
    'runtime',
    '__fixtures__'
  )
  const transcripts = readdirSync(fixtureDir).filter((entry) => entry.endsWith('.txt'))

  it.each(transcripts)('%s carries no account identifier or credential', (name) => {
    const findings = scanTranscriptForSecrets(readFileSync(join(fixtureDir, name), 'utf8'))
    expect(findings, formatFindings(name, findings)).toEqual([])
  })
})
