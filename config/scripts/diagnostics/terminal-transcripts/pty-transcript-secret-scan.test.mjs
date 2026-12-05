// Pin identifier shapes from live agent transcripts so the commit-time scrub gate cannot leak account IDs.
import { readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatFindings,
  redactTranscript,
  scanTranscriptForSecrets
} from './pty-transcript-secret-scan.mjs'

// Exact outcomes must not depend on who runs the tests or on which machine.
function mockHost({ username, hostname }) {
  vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), username })
  vi.spyOn(os, 'hostname').mockReturnValue(hostname)
}

beforeEach(() => mockHost({ username: 'qzscanuser', hostname: 'qzscanhost' }))
afterEach(() => vi.restoreAllMocks())

function kindsAndMatches(text) {
  return scanTranscriptForSecrets(text).map((finding) => [finding.kind, finding.match])
}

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

  it('redacts a whole Windows profile name with spaces when a separator closes it', () => {
    const text = [
      'C:\\Users\\Qz Jane Doe\\AppData',
      '"cwd": "C:\\\\Users\\\\Qz O\'Neil (Ops)\\\\repo"',
      'file:///c:/Users/Qz José/repo',
      'C:\\Users\\qzrec is at /tmp/x'
    ].join('\n')
    expect(kindsAndMatches(text)).toEqual([
      ['home-directory-user', 'Qz Jane Doe'],
      ['home-directory-user', "Qz O'Neil (Ops)"],
      ['home-directory-user', 'Qz José'],
      // Everything up to the next separator is the component, so no part of it is left readable.
      ['home-directory-user', 'qzrec is at ']
    ])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe(
      [
        `C:\\Users\\${'x'.repeat(11)}\\AppData`,
        `"cwd": "C:\\\\Users\\\\${'x'.repeat(15)}\\\\repo"`,
        `file:///c:/Users/${'x'.repeat(7)}/repo`,
        `C:\\Users\\${'x'.repeat(12)}/tmp/x`
      ].join('\n')
    )
    expect(redacted).toHaveLength(text.length)
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })

  it('redacts a whole Windows profile name with spaces that is the scanning account', () => {
    mockHost({ username: 'Qz Jane', hostname: 'qzscanhost' })
    const text = 'C:\\Users\\Qz Jane\\AppData whoami: Qz Jane'
    expect(kindsAndMatches(text)).toEqual([
      ['home-directory-user', 'Qz Jane'],
      ['local-username', 'Qz Jane']
    ])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe('C:\\Users\\xxxxxxx\\AppData whoami: xxxxxxx')
    expect(redacted).toHaveLength(text.length)
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })

  // Each component fails a narrower name rule (a trailing space, `@`, over 64 characters, a character
  // Windows forbids), which once let a shorter rule claim a prefix and leave the rest readable.
  const longProfile = `Qz ${'a'.repeat(70)}`
  const awkwardProfiles = [
    'Qz Jane Doe ',
    'qz.jane@corp',
    'qz.jane@corp.io',
    longProfile,
    'Qz:Jane|Doe*',
    'Qz<Jane>?'
  ]

  it.each(awkwardProfiles)('redacts the whole Windows profile %j and rescans clean', (profile) => {
    const text = [
      `C:\\Users\\${profile}\\AppData`,
      `"cwd": "C:\\\\Users\\\\${profile}\\\\repo"`,
      `file:///c:/Users/${profile}/repo`,
      `x \\\\\\Users\\${profile}\\y`,
      `x \\home\\${profile}\\y`
    ].join('\n')
    const redacted = redactTranscript(text)
    const name = 'x'.repeat(profile.length)
    expect(redacted.text).toBe(
      [
        `C:\\Users\\${name}\\AppData`,
        `"cwd": "C:\\\\Users\\\\${name}\\\\repo"`,
        `file:///c:/Users/${name}/repo`,
        `x \\\\\\Users\\${name}\\y`,
        `x \\home\\${name}\\y`
      ].join('\n')
    )
    expect(redacted.text).toHaveLength(text.length)
    expect(redacted.residual).toEqual([])
    expect(scanTranscriptForSecrets(redacted.text)).toEqual([])
  })

  it.each([...awkwardProfiles, 'Qz Jane Doe@x'])(
    'redacts the whole Windows profile %j when the scanning account knows all or part of it',
    (profile) => {
      for (const username of [profile, profile.slice(0, 5), 'qzscanuser']) {
        mockHost({ username, hostname: 'qzscanhost' })
        const text = `C:\\Users\\${profile}\\AppData whoami: ${username}`
        const redacted = redactTranscript(text)
        // The standalone name gets its own kind's placeholder (an address keeps an email shape).
        expect(redacted.text.startsWith(`C:\\Users\\${'x'.repeat(profile.length)}\\AppData `)).toBe(
          true
        )
        expect(redacted.text).toHaveLength(text.length)
        expect(redacted.text).not.toContain(username)
        expect(redacted.residual).toEqual([])
        expect(scanTranscriptForSecrets(redacted.text)).toEqual([])
      }
    }
  )

  it('ends a Windows profile that no separator closes at a character Windows forbids', () => {
    const text = [
      'PS C:\\Users\\Qz Jane Doe> claude --resume',
      '"cwd":"C:\\\\Users\\\\Qz Jane","b":"D:\\\\x"',
      'C:\\Users\\Qz Jane is signed in'
    ].join('\n')
    const redacted = redactTranscript(text)
    expect(redacted.text).toBe(
      [
        `PS C:\\Users\\${'x'.repeat(11)}> claude --resume`,
        `"cwd":"C:\\\\Users\\\\${'x'.repeat(7)}","b":"D:\\\\x"`,
        `C:\\Users\\${'x'.repeat('Qz Jane is signed in'.length)}`
      ].join('\n')
    )
    expect(redacted.residual).toEqual([])
    expect(scanTranscriptForSecrets(redacted.text)).toEqual([])
  })

  it('keeps approved placeholders stable on a host whose account name is one of them', () => {
    mockHost({ username: 'user', hostname: 'qzscanhost' })
    const text = [
      '/home/user/repo user@example.com',
      '/Users/00000000-0000-4000-8000-000000000000/repo uuuu@example.com'
    ].join('\n')
    expect(scanTranscriptForSecrets(text)).toEqual([])
    expect(redactTranscript(text).text).toBe(text)
    // A real address still goes whole, not just the part matching this host.
    expect(redactTranscript('mail user@corp.io').text).toBe('mail XXXXXXXXXXXX')
  })

  it('lets a generic host account name hide neither a token nor the hostname around it', () => {
    mockHost({ username: 'runner', hostname: 'runner-qzbox' })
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
  })

  it('redacts a whole address that contains the scanning user name', () => {
    mockHost({ username: 'qzr', hostname: 'qzscanhost' })
    const text = 'from qzr.dev@corp.io and qzr@example.com'
    const redacted = redactTranscript(text).text
    expect(redacted).toBe('from uuu@example.com and uuu@example.com')
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })

  it('redacts a whole recorded home name that contains the scanning user name', () => {
    mockHost({ username: 'qzr', hostname: 'qzscanhost' })
    const text = 'exec /Users/qzrecorder/.local/bin/claude'
    expect(redactTranscript(text).text).toBe('exec /Users/xxxxxxxxxx/.local/bin/claude')
  })
})

describe('local account policy', () => {
  it('reports a generic host account nowhere, standalone or as a home folder', () => {
    mockHost({ username: 'runner', hostname: 'qzbox' })
    const text = 'test runner done in /home/runner/work on qzbox'
    expect(kindsAndMatches(text)).toEqual([['local-hostname', 'qzbox']])
    expect(redactTranscript(text).text).toBe('test runner done in /home/runner/work on xxxxx')
  })

  it('reports a personal host account standalone but keeps approved home placeholders', () => {
    mockHost({ username: 'qzrunner', hostname: 'qzbox' })
    const text = 'whoami: qzrunner\n/home/user/repo /Users/Shared/cache /home/runner/work'
    expect(kindsAndMatches(text)).toEqual([['local-username', 'qzrunner']])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe('whoami: xxxxxxxx\n/home/user/repo /Users/Shared/cache /home/runner/work')
    expect(redacted).toHaveLength(text.length)
  })

  it('keeps a placeholder stable when a host name is part of it, yet still finds that name elsewhere', () => {
    mockHost({ username: 'hare', hostname: 'unn' })
    const text = '/Users/Shared/cache /home/runner/work hare unn'
    expect(kindsAndMatches(text)).toEqual([
      ['local-username', 'hare'],
      ['local-hostname', 'unn']
    ])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe('/Users/Shared/cache /home/runner/work xxxx xxx')
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })
})

describe('hostname precedence', () => {
  it('redacts the whole hostname even when the account name is part of it', () => {
    mockHost({ username: 'qzr', hostname: 'qzr-mbp' })
    const text = [
      'qzr@qzr-mbp ~/repo % whoami',
      'qzr',
      'exec /Users/qzr/.local/bin/claude',
      'mail qzr.dev@corp.io',
      'agy --conversation=26dc1986-9eec-456a-a534-d93e5c1076c2'
    ].join('\n')
    expect(kindsAndMatches(text)).toEqual([
      ['local-username', 'qzr'],
      ['local-hostname', 'qzr-mbp'],
      ['local-username', 'qzr'],
      ['home-directory-user', 'qzr'],
      ['email', 'qzr.dev@corp.io'],
      ['uuid', '26dc1986-9eec-456a-a534-d93e5c1076c2']
    ])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe(
      [
        'xxx@xxxxxxx ~/repo % whoami',
        'xxx',
        'exec /Users/xxx/.local/bin/claude',
        'mail uuu@example.com',
        'agy --conversation=00000000-0000-4000-8000-000000000000'
      ].join('\n')
    )
    expect(redacted).toHaveLength(text.length)
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })

  it('redacts the whole account name when the hostname is part of it', () => {
    mockHost({ username: 'qzbox-admin', hostname: 'qzbox' })
    const text = 'qzbox-admin@qzbox $'
    const redacted = redactTranscript(text).text
    expect(redacted).toBe('xxxxxxxxxxx@xxxxx $')
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })
})

describe('placeholder exemptions', () => {
  const token = 'Q7mZ2pK9vR4tW8yB3nC6hJ1fL5dS0gAe4Uo8Ix2Ny6'

  it('keeps short numbered home placeholders but reports an overlong one', () => {
    const overlong = `user${'4'.repeat(40)}`
    const text = `/home/user1/a /Users/USER123/b /home/someuser/c\n/home/${overlong}/src`
    expect(kindsAndMatches(text)).toEqual([['home-directory-user', overlong]])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe(
      `/home/user1/a /Users/USER123/b /home/someuser/c\n/home/${'x'.repeat(44)}/src`
    )
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })

  it('lets no approved placeholder silence a token inside it', () => {
    const text = `mail ${token}@example.com`
    expect(kindsAndMatches(text)).toEqual([['opaque-token', token]])
    const redacted = redactTranscript(text).text
    expect(redacted).toBe(`mail ${'X'.repeat(42)}@example.com`)
    expect(scanTranscriptForSecrets(redacted)).toEqual([])
  })
})

describe('redaction', () => {
  it('leaves the rest of the screen byte-for-byte untouched', () => {
    const text = 'line one\nuser@corp.io\nline three'
    expect(redactTranscript(text).text).toBe('line one\nXXXXXXXXXXXX\nline three')
  })

  it('redacts a whole token that a local name only partly claimed', () => {
    const half = 'Q7mZ2pK9vR4tW8yB3nC6hJ1fL5dS0gA'
    const text = `key=${half}qzscanuser${half} host=${half}qzscanhost end`
    // The local names own those spans, so a single pass would leave the rest of each token readable.
    expect(kindsAndMatches(text)).toEqual([
      ['local-username', 'qzscanuser'],
      ['local-hostname', 'qzscanhost']
    ])
    const result = redactTranscript(text)
    expect(result.text).toBe(`key=${'X'.repeat(72)} host=${'X'.repeat(41)} end`)
    expect(result.text).toHaveLength(text.length)
    expect(result.residual).toEqual([])
    expect(scanTranscriptForSecrets(result.text)).toEqual([])
  })
})

describe('committed transcripts', () => {
  // Enforce in CI: recorder warnings can be skipped, while committed transcripts persist.
  // The file-level host mock keeps this gate host-independent; home-directory-user still finds
  // whoever recorded a transcript.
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
