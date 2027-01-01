import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('@orca/process-host', () => ({ spawnProcess: spawn }))

import { startGajaeCodeBroker } from './gajae-code-broker'

const dirs: string[] = []
afterEach(async () => {
  spawn.mockReset()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function fakeChild(answer?: string) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(() => true)
  })
  queueMicrotask(() => {
    if (answer !== undefined) {
      child.stdout.write(`${answer}\n`)
    } else {
      child.emit('close', 1)
    }
  })
  return child
}

it('refuses the launch when the shared broker cannot be started ahead of the chat', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gjc-broker-fail-'))
  dirs.push(dir)
  spawn.mockImplementation(() => fakeChild())
  await expect(
    startGajaeCodeBroker({ command: 'gjc', prefixArgs: [], env: { GJC_CODING_AGENT_DIR: dir } })
  ).rejects.toThrow(
    /could not start the Gajae Code session broker.*exited with 1 before it answered/
  )
})

it('completes when the broker answers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gjc-broker-ok-'))
  dirs.push(dir)
  spawn.mockImplementation(() => fakeChild('[]'))
  await expect(
    startGajaeCodeBroker({ command: 'gjc', prefixArgs: [], env: { GJC_CODING_AGENT_DIR: dir } })
  ).resolves.toBeUndefined()
})
