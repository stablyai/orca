import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { expect, it } from 'vitest'
import { readCrashpadPipeState } from './crashpad-pipe-state'

it('does not attribute an inherited Crashpad pipe to this browser', async () => {
  expect(await readCrashpadPipeState(`\\\\.\\pipe\\crashpad_${process.pid + 1}_other`)).toBe(
    'unknown'
  )
})

it.runIf(process.platform === 'win32')(
  'distinguishes a listening Crashpad pipe from a closed one',
  async () => {
    const name = `\\\\.\\pipe\\crashpad_${process.pid}_${randomUUID()}`
    const server = createServer()
    server.listen(name)
    await once(server, 'listening')
    try {
      expect(await readCrashpadPipeState(name)).toBe('present')
    } finally {
      server.close()
      await once(server, 'close')
    }
    expect(await readCrashpadPipeState(name)).toBe('missing')
  }
)
