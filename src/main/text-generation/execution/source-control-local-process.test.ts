import { expect, it } from 'vitest'
import { createFakeSpawnedChild } from '../../../shared/__fixtures__/fake-spawned-child'
import { runLocalSourceControlPlan } from './source-control-local-process'

// A pipe can cut a UTF-8 character in two; neither half may become U+FFFD in the generated text.
it('keeps a UTF-8 character that arrives split across two stdout chunks', async () => {
  const child = createFakeSpawnedChild()
  const execution = runLocalSourceControlPlan({
    plan: { binary: 'agent', args: [], stdinPayload: null, label: 'agent' },
    cwd: process.cwd(),
    env: {},
    operation: 'commit-message',
    spawnAgent: () => child
  })
  const bytes = Buffer.from('修复终端乱码')
  child.stdout.emit('data', bytes.subarray(0, 2))
  child.stdout.emit('data', bytes.subarray(2))
  child.emit('close', 0)
  expect(await execution.result).toEqual({
    success: true,
    rawOutput: '修复终端乱码',
    agentLabel: 'agent'
  })
  await execution.processClosed
})
