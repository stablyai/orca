import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type * as Supervisor from '../../provider-process/provider-process-supervisor'
import { probeOpenCodeLaunchModelContext } from './opencode-launch-model-context'

// The POSIX supervisor is a native build CI unit tests lack; the direct spawn path is otherwise real.
vi.mock('../../provider-process/provider-process-supervisor', async (importOriginal) => {
  const actual = await importOriginal<typeof Supervisor>()
  return {
    ...actual,
    createProviderSpawnSpec: (
      ...[launch, env, , options]: Parameters<typeof actual.createProviderSpawnSpec>
    ) => actual.createProviderSpawnSpec(launch, env, 'win32', options)
  }
})

describe.skipIf(process.platform === 'win32')('probeOpenCodeLaunchModelContext', () => {
  it('re-polls /api/agent past an empty background-load reply until the primary agent appears', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-opencode-probe-'))
    let requests = 0
    const server = createServer((_req, res) => {
      const data = ++requests > 1 ? [{ id: 'build', mode: 'primary' }] : []
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ location: { directory }, data }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('agent server has no TCP port')
    }
    const executable = join(directory, 'fake-opencode.cjs')
    writeFileSync(
      executable,
      [
        '#!/usr/bin/env node',
        `process.stdout.write('server listening on http://127.0.0.1:${address.port}\\n')`,
        'setInterval(() => {}, 10_000)'
      ].join('\n')
    )
    chmodSync(executable, 0o755)
    try {
      const context = await probeOpenCodeLaunchModelContext({
        executable,
        cwd: directory,
        env: process.env
      })
      expect(context).toEqual({ primaryAgent: 'build' })
      expect(requests).toBe(2)
    } finally {
      server.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
