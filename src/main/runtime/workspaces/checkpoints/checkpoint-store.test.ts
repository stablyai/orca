import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CheckpointCard } from '#shared/rpc-contract/workspaces/worktree-checkpoint'
import { appendCheckpoint, checkpointHistory, getCheckpoint } from './checkpoint-store'
it('publishes one winner per head and preserves older handoffs through restore', async ({
  onTestFinished
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-checkpoint-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const target = { host: 'local', workspace: 'demo', series: 'wt2:local:first' }
  const worktree = 'id:demo'
  const read = () => getCheckpoint(directory, target.series)
  const save = (ifRevision: string, goal: string) =>
    appendCheckpoint(
      directory,
      target,
      {
        worktree,
        ifRevision,
        card: CheckpointCard.parse({ schemaVersion: 1, status: 'blocked', goal })
      },
      () => {}
    )
  const empty = await read()
  const replacement = await getCheckpoint(directory, 'wt2:local:replacement')
  await expect(save(replacement.headRevision, 'wrong workspace')).rejects.toThrow(
    'revision conflict'
  )
  const first = await save(empty.headRevision, 'first')
  const writers = await Promise.allSettled([
    save(first.headRevision, 'second'),
    save(first.headRevision, 'competing')
  ])
  expect(writers.filter((w) => w.status === 'fulfilled')).toHaveLength(1)
  const second = await read()
  expect(second.headVersion).toBe(2)
  expect(['second', 'competing']).toContain(second.checkpoint?.goal)
  const restore = { worktree, fromVersion: 1, ifRevision: second.headRevision }
  await expect(
    appendCheckpoint(directory, target, restore, () => {
      throw new Error('removed')
    })
  ).rejects.toThrow('removed')
  await appendCheckpoint(directory, target, restore, () => {})
  expect((await read()).checkpoint).toMatchObject({
    version: 3,
    goal: 'first',
    restoredFrom: 1,
    supersedes: 2
  })
  expect((await getCheckpoint(directory, target.series, 2)).checkpoint?.goal).toBe(
    second.checkpoint?.goal
  )
  expect((await checkpointHistory(directory, target.series)).entries.map((e) => e.version)).toEqual(
    [3, 2, 1]
  )
})
