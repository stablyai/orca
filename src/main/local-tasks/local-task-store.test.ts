import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claimLocalTask } from '../../shared/local-tasks/local-task'
import { changeLocalTask, createLocalTask, listLocalTasks } from './local-task-store'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-local-tasks-'))
  process.env.ORCA_LOCAL_TASKS_DIR = dir
})

afterEach(() => {
  delete process.env.ORCA_LOCAL_TASKS_DIR
  rmSync(dir, { recursive: true, force: true })
})

describe('local task store', () => {
  it('lets exactly one of two simultaneous claims win, and names the winner to the loser', async () => {
    const { id } = await createLocalTask({ title: 'Review the guide' })
    const results = await Promise.allSettled(
      ['agent-a', 'agent-b'].map((name) => changeLocalTask(id, (t) => claimLocalTask(t, name)))
    )
    const won = results.filter((r) => r.status === 'fulfilled')
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(won).toHaveLength(1)
    expect(lost).toHaveLength(1)
    const [task] = await listLocalTasks()
    expect(task.status).toBe('in_progress')
    expect(String(lost[0].reason.message)).toContain(task.owner)
  })

  it('skips malformed task files instead of failing the whole list', async () => {
    writeFileSync(join(dir, 'T-7.md'), 'no frontmatter at all\n')
    writeFileSync(join(dir, 'T-8.md'), '---\ntitle: [unclosed\n---\n')
    writeFileSync(join(dir, 'T-9.md'), '---\nstatus: todo\n---\nmissing title\n')
    writeFileSync(join(dir, 'T-10.md'), '---\ntitle: Odd\nstatus: someday\n---\n')
    await createLocalTask({ title: 'Valid' })
    const tasks = await listLocalTasks()
    expect(tasks.map((t) => t.title)).toEqual(['Valid'])
  })

  it('never reuses a task number, even after its file is deleted', async () => {
    await createLocalTask({ title: 'one' })
    const second = await createLocalTask({ title: 'two' })
    rmSync(join(dir, `${second.id}.md`))
    const third = await createLocalTask({ title: 'three' })
    expect([second.id, third.id]).toEqual(['T-2', 'T-3'])
  })
})
