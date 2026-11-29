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

  it('lets a whole email or UUID home name keep its own redaction', () => {
    const text = [
      '/home/qz.rec@corp.io/src',
      '/home/user1@corp.io/src',
      '/Users/26dc1986-9eec-456a-a534-d93e5c1076c2/src',
      '/Users/qz-26dc1986-9eec-456a-a534-d93e5c1076c2/src'
    ].join('\n')
    expect(scanTranscriptForSecrets(text).map((finding) => [finding.kind, finding.match])).toEqual([
      ['email', 'qz.rec@corp.io'],
      ['email', 'user1@corp.io'],
      ['uuid', '26dc1986-9eec-456a-a534-d93e5c1076c2'],
      ['home-directory-user', 'qz-26dc1986-9eec-456a-a534-d93e5c1076c2']
    ])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe(
      [
        '/home/uu@example.com/src',
        '/home/u@example.com/src',
        '/Users/00000000-0000-4000-8000-000000000000/src',
        `/Users/${'x'.repeat(39)}/src`
      ].join('\n')
    )
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })

  it('finds Windows profile folders in any letter case or JSON escaping, but not URL routes', () => {
    const text = [
      'C:\\users\\qzrec\\AppData',
      'D:\\USERS\\qzrec',
      'file:///c:/UsErS/qzrec/repo',
      '"cwd": "C:\\\\Users\\\\qzrec\\\\repo"',
      'GET /users/qzrec https://api.example.org/users/qzrec src\\users\\qzrec /HOME/qzrec'
    ].join('\n')
    const redacted = redactTranscript(text).text
    expect(redacted).toBe(
      [
        'C:\\users\\xxxxx\\AppData',
        'D:\\USERS\\xxxxx',
        'file:///c:/UsErS/xxxxx/repo',
        '"cwd": "C:\\\\Users\\\\xxxxx\\\\repo"',
        'GET /users/qzrec https://api.example.org/users/qzrec src\\users\\qzrec /HOME/qzrec'
      ].join('\n')
    )
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })

  it('keeps approved placeholders stable on a host whose account name is one of them', () => {
    const userInfo = vi
      .spyOn(os, 'userInfo')
      .mockReturnValue({ ...os.userInfo(), username: 'user' })
    try {
      const text = [
        '/home/user/repo user@example.com',
        '/Users/00000000-0000-4000-8000-000000000000/repo uuuu@example.com'
      ].join('\n')
      expect(scanTranscriptForSecrets(text)).toEqual([])
      expect(redactTranscript(text).text).toBe(text)
      // A real address still goes whole, not just the part matching this host.
      expect(redactTranscript('mail user@corp.io').text).toBe('mail XXXXXXXXXXXX')
    } finally {
      userInfo.mockRestore()
    }
  })

  it('lets a generic host account name hide neither a token nor the hostname around it', () => {
    const userInfo = vi
      .spyOn(os, 'userInfo')
      .mockReturnValue({ ...os.userInfo(), username: 'runner' })
    const hostname = vi.spyOn(os, 'hostname').mockReturnValue('runner-qzbox')
    try {
      const half = 'Q7mZ2pK9vR4tW8yB3nC6hJ1fL5dS0gA'
      const text = [
        `key=${half}runner${half}`,
        'host runner-qzbox up',
        `/home/runner/${half}${half}`,
        'test runner done'
      ].join('\n')
      expect(scanTranscriptForSecrets(text).map((finding) => finding.kind)).toEqual([
        'opaque-token',
        'local-hostname',
        'opaque-token'
      ])
      const redacted = redactTranscript(text).text
      expect(redacted).toBe(
        [
          `key=${'X'.repeat(68)}`,
          'host xxxxxxxxxxxx up',
          `/home/runner/${'X'.repeat(62)}`,
          'test runner done'
        ].join('\n')
      )
      expect(scanTranscriptForSecrets(redacted)).toEqual([])
    } finally {
      hostname.mockRestore()
      userInfo.mockRestore()
    }
  })

  it('redacts a whole address that contains the scanning user name', () => {
    const userInfo = vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), username: 'qzr' })
    try {
      const text = 'from qzr.dev@corp.io and qzr@example.com'
      const redacted = redactTranscript(text).text
      expect(redacted).toBe('from uuu@example.com and uuu@example.com')
      expect(scanTranscriptForSecrets(redacted)).toEqual([])
    } finally {
      userInfo.mockRestore()
    }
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
