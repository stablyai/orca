import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { deleteOpenCodeSessionWithCli } from './session-delete-command'

vi.mock('../../codex-cli/command', () => ({
  resolveOpenCodeCommandForDelete: () => 'fixture-opencode'
}))

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    runProcess: (options: Parameters<typeof actual.runProcess>[0]) =>
      actual.runProcess({
        ...options,
        program: process.execPath,
        args: [
          '-e',
          `
            const env = process.env
            const path = process.argv.includes('--standalone') ? '/private' : '/shared'
            fetch(env.FIXTURE_ENDPOINT + path, {
              method: 'POST',
              body: JSON.stringify({
                config: env.OPENCODE_CONFIG_DIR,
                overlay: env.ORCA_OPENCODE_CONFIG_DIR,
                source: env.ORCA_OPENCODE_SOURCE_CONFIG_DIR,
                auth: env.OPENCODE_AUTH_CONTENT,
                db: env.OPENCODE_DB
              }),
              signal: AbortSignal.timeout(2000)
            }).then(response => { process.exitCode = response.ok ? 0 : 1 })
          `,
          '--',
          ...(options.args ?? [])
        ]
      })
  }
})

it('keeps chat instructions off the shared service and preserves host config and store selection', async () => {
  const requests: unknown[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(chunk)
    }
    requests.push({ path: request.url, ...JSON.parse(Buffer.concat(chunks).toString()) })
    response.writeHead(204).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a TCP fixture endpoint')
    }
    vi.stubEnv('FIXTURE_ENDPOINT', `http://127.0.0.1:${address.port}`)
    vi.stubEnv('OPENCODE_AUTH_CONTENT', 'fixture-account')
    vi.stubEnv('OPENCODE_CONFIG_DIR', 'fixture-chat')
    vi.stubEnv('ORCA_OPENCODE_CONFIG_DIR', 'fixture-chat')
    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', 'fixture-host')
    const dbPath = join(homedir(), '.local', 'share', 'opencode', 'opencode.db')
    const separateDb = join(homedir(), 'fixture-account', 'opencode.db')

    await expect(
      deleteOpenCodeSessionWithCli({ dbPath, sessionId: 'ses_fixture' })
    ).resolves.toEqual({ outcome: 'deleted' })
    vi.stubEnv('ORCA_OPENCODE_SOURCE_CONFIG_DIR', undefined)
    await expect(
      deleteOpenCodeSessionWithCli({ dbPath, sessionId: 'ses_fixture' })
    ).resolves.toEqual({ outcome: 'deleted' })
    vi.stubEnv('OPENCODE_CONFIG_DIR', 'fixture-explicit')
    await expect(
      deleteOpenCodeSessionWithCli({ dbPath: separateDb, sessionId: 'ses_fixture' })
    ).resolves.toEqual({ outcome: 'deleted' })
    expect(requests).toEqual([
      { path: '/shared', config: 'fixture-host', auth: 'fixture-account' },
      { path: '/shared', auth: 'fixture-account' },
      {
        path: '/private',
        config: 'fixture-explicit',
        auth: 'fixture-account',
        db: separateDb
      }
    ])
  } finally {
    vi.unstubAllEnvs()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
