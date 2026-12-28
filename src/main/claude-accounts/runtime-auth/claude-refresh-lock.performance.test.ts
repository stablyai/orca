// #78134 guarded against simultaneous stops exhausting the filesystem pool. Include unsupervised Windows chats.
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { it } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import type { ProviderChild } from '../../provider-process/provider-child'
import { createProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'
import { bindClaudeRefreshWait } from './claude-refresh-lock'

it('checks one folder once when a workspace closes many idle Claude chats', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'claude-stops-'))
  const spec = createProviderSpawnSpec(
    { command: 'claude', args: [], cwd },
    { CLAUDE_CODE_ENTRYPOINT: 'orca', CLAUDE_CONFIG_DIR: cwd },
    'win32'
  )
  const io = countIo()
  try {
    await expectIoAtScale(
      (size) =>
        Array.from({ length: size }, (_, i) => {
          const stdout = new PassThrough()
          stdout.write('ready')
          stdout.read()
          const child: ProviderChild = Object.assign(new EventEmitter(), {
            pid: i + 100,
            connected: false,
            killed: false,
            exitCode: null,
            signalCode: null,
            kill: () => false,
            stdout,
            stdin: new PassThrough(),
            stderr: new PassThrough()
          })
          bindClaudeRefreshWait(child, spec)
          return child
        }),
      async (children) => {
        await Promise.all(children.map((child) => child.waitForClaudeRefresh?.()))
      },
      { io, n: 5, ceiling: { fs: 1, rpc: 0, sql: 0 } }
    )
  } finally {
    io.restore()
    await rm(cwd, { recursive: true, force: true })
  }
})
