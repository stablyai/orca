import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createOpenCodeAcpConnection } from './opencode-acp-connection'

const disposals: (() => unknown)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0).toReversed()) {
    await dispose()
  }
})

it('forwards the prompt send observer through OpenCodeAcpConnection.prompt', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-opencode-acp-'))
  const connection = createOpenCodeAcpConnection({
    command: process.execPath,
    args: ['-e', 'process.stdin.resume()'],
    cwd: folder,
    env: {}
  })
  disposals.push(
    () => rm(folder, { recursive: true, force: true }),
    () => connection.close()
  )
  Object.assign(connection, { started: { sessionId: 'opencode-session' } })
  const call = vi.fn(async () => ({ stopReason: 'end_turn' }))
  Object.assign(connection, { call })
  const onBeforeSend = vi.fn()
  await connection.prompt([{ type: 'text', text: 'hello' }], undefined, undefined, undefined, {
    onBeforeSend
  })
  expect(onBeforeSend).toHaveBeenCalledTimes(1)
  expect(call).toHaveBeenCalledWith(
    'session/prompt',
    expect.objectContaining({ sessionId: 'opencode-session' }),
    expect.anything(),
    expect.any(Function),
    null,
    expect.objectContaining({ rejected: expect.any(Function) })
  )
})
