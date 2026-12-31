import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  providerExecutableMissing,
  providerLaunchFolderMissing
} from '../../provider-process/provider-executable-missing'
import { createAcpAgentConnection } from './acp-agent-connection'

function makeFailingChild(errorToEmit: NodeJS.ErrnoException): {
  child: ChildProcess
  emitClose: () => void
} {
  const emitter = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AcpAgentConnection only uses streams, EventEmitter, pid and kill.
  const child = Object.assign(emitter, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: undefined,
    kill: () => true
  }) as unknown as ChildProcess
  queueMicrotask(() => {
    emitter.emit('error', errorToEmit)
  })
  return {
    child,
    emitClose: () => {
      emitter.emit('close', null, null)
    }
  }
}

describe('AcpAgentConnection early spawn error absence tagging', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'orca-acp-spawn-err-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('tags initialize rejection with providerExecutableMissing before close arrives', async () => {
    const enoent: NodeJS.ErrnoException = Object.assign(new Error('spawn grok ENOENT'), {
      code: 'ENOENT',
      path: 'grok'
    })
    const fake = makeFailingChild(enoent)
    const connection = createAcpAgentConnection(
      { command: 'grok', args: ['acp'], cwd: root, env: {} },
      {},
      () => fake.child
    )

    try {
      let caught: unknown
      try {
        await connection.initialize()
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(Error)
      expect(providerExecutableMissing(caught)).toBe(true)
      expect(providerLaunchFolderMissing(caught)).toBe(false)
    } finally {
      fake.emitClose()
    }
  })

  it('tags initialize rejection with providerLaunchFolderMissing when cwd does not exist', async () => {
    const missingCwd = path.join(root, 'gone-worktree')
    const enoent: NodeJS.ErrnoException = Object.assign(new Error('spawn grok ENOENT'), {
      code: 'ENOENT',
      path: 'grok'
    })
    const fake = makeFailingChild(enoent)
    const connection = createAcpAgentConnection(
      { command: 'grok', args: ['acp'], cwd: missingCwd, env: {} },
      {},
      () => fake.child
    )

    try {
      let caught: unknown
      try {
        await connection.initialize()
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(Error)
      expect(providerLaunchFolderMissing(caught)).toBe(true)
      expect(providerExecutableMissing(caught)).toBe(false)
    } finally {
      fake.emitClose()
    }
  })
})
