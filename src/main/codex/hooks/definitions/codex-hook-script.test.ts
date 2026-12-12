import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { readSpoolFile } from '../../../../shared/agent-hook-listener/transport/agent-hook-spool'
import { getManagedScript } from './codex-hook-script'

it.skipIf(process.platform === 'win32')(
  'queues only undelivered Codex status events even when a prompt names a tool event',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-codex-spool-'))
    let status = 200
    const server = createServer((req, res) => {
      req.resume()
      res.writeHead(status).end()
    })
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Missing listener port')
      }
      const script = join(dir, 'hook.sh')
      const endpoint = join(dir, 'endpoint.env')
      await writeFile(script, getManagedScript('posix'))
      await writeFile(endpoint, 'ORCA_AGENT_HOOK_TRANSPORT=raw-json-v1\n')
      const send = async (payload: object) => {
        const result = await runProcess({
          program: '/bin/sh',
          args: [script],
          env: {
            PATH: '/usr/bin:/bin',
            ORCA_PANE_KEY: 'test',
            ORCA_AGENT_HOOK_ENDPOINT: endpoint,
            ORCA_AGENT_HOOK_PORT: String(address.port),
            ORCA_AGENT_HOOK_TOKEN: 'test'
          },
          input: JSON.stringify(payload),
          timeoutMs: 5000
        })
        expect(result.code).toBe(0)
      }
      await send({ hook_event_name: 'SessionStart' })
      status = 503
      await send({ hook_event_name: 'PostToolUse' })
      const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'PreToolUse' }
      await send(prompt)
      await writeFile(endpoint, '')
      await send({ hook_event_name: 'Stop' })
      const spool = join(dir, 'spool')
      const [file] = await readdir(spool)
      const { records } = readSpoolFile(join(spool, file))
      expect(records.map((record) => record.payload)).toEqual([prompt, { hook_event_name: 'Stop' }])
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
)
