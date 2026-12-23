import { describe, expect, it } from 'vitest'
import { redactSecrets } from '../redaction'
import { sanitizeMcpServer } from './redaction'
import { githubRepository } from './review-state'

describe('agent definition redaction', () => {
  it('removes known token shapes from free text', () => {
    const secrets = [
      `sk-ant-api03-${'a1B2'.repeat(8)}`,
      `ghp_${'a1B2'.repeat(9)}`,
      `github_pat_${'a1B2'.repeat(9)}`,
      'xoxb-123456789012-abcdefghij',
      'AKIAIOSFODNN7EXAMPLE',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
      'hunter2hunter2',
      'MIIEvQIBADANBg'
    ]
    const text = [
      ...secrets.slice(0, 6),
      'postgres://admin:hunter2hunter2@db.example.com/x',
      'password=hunter2hunter2',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----'
    ].join('\n')
    const redacted = redactSecrets(text)
    for (const secret of secrets) {
      expect(redacted).not.toContain(secret)
    }
    expect(redactSecrets('Use token: ${API_TOKEN} and keep the task-runner-in-review.')).toBe(
      'Use token: ${API_TOKEN} and keep the task-runner-in-review.'
    )
  })

  it('keeps only allowlisted MCP fields and key names', () => {
    expect(
      sanitizeMcpServer('db', {
        command: '/opt/bin/npx --api-key=s3cretvalue',
        args: ['--token', 's3cretvalue'],
        env: { DB_PASSWORD: 's3cretvalue' },
        cwd: '/s3cretvalue'
      })
    ).toEqual({
      name: 'db',
      transport: 'stdio',
      command: 'npx',
      url: null,
      envKeys: ['DB_PASSWORD'],
      headerKeys: []
    })
    expect(
      sanitizeMcpServer('web', {
        type: 'http',
        url: 'https://user:s3cretvalue@mcp.example.com/v1/a8Fk2lQz9xYb3nRt7uWc5dEm/mcp?key=s3cretvalue#s3cretvalue',
        headers: { Authorization: 'Bearer s3cretvalue' }
      })
    ).toEqual({
      name: 'web',
      transport: 'http',
      command: null,
      url: 'https://mcp.example.com/v1/[redacted]/mcp',
      envKeys: [],
      headerKeys: ['Authorization']
    })
    const variable = sanitizeMcpServer('v', { url: 'https://x.test/${KEY:-s3cretvalue}' })
    expect(JSON.stringify(variable)).not.toContain('s3cretvalue')
    const assigned = sanitizeMcpServer('a', { command: 'TOKEN=s3cretvalue run' })
    expect(JSON.stringify(assigned)).not.toContain('s3cretvalue')
  })

  it('drops credentials from a repository remote', () => {
    expect(githubRepository('https://x-access-token:s3cretvalue@github.com/acme/app.git\n')).toBe(
      'acme/app'
    )
    expect(githubRepository('git@github.com:acme/app.git')).toBe('acme/app')
    expect(githubRepository('https://github.com.evil.test/acme/app')).toBeNull()
  })
})
