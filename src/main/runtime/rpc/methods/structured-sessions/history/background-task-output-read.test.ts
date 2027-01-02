import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readBackgroundTaskOutput } from './background-task-output-read'

const MISSING = { status: 'missing' }

let root: string
let tasks: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-task-output-'))
  tasks = join(root, 'tasks')
  mkdirSync(tasks)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('readBackgroundTaskOutput', () => {
  it('reads only the named task log', async () => {
    writeFileSync(join(tasks, 'b1.output'), 'Reply from 127.0.0.1\n')
    writeFileSync(join(root, 'secret.txt'), 'secret')
    writeFileSync(join(tasks, 'b1.txt'), 'secret')

    expect(await readBackgroundTaskOutput(join(tasks, 'b1.output'), 'b1')).toMatchObject({
      status: 'read',
      text: 'Reply from 127.0.0.1\n',
      truncated: false
    })
    expect(await readBackgroundTaskOutput(join(tasks, 'b1.output'), 'b2')).toEqual(MISSING)
    expect(await readBackgroundTaskOutput(join(tasks, 'b1.txt'), 'b1')).toEqual(MISSING)
    expect(await readBackgroundTaskOutput(join(root, 'secret.txt'), 'secret')).toEqual(MISSING)
    expect(await readBackgroundTaskOutput(`${tasks}/../tasks/b1.output`, 'b1')).toEqual(MISSING)
    expect(await readBackgroundTaskOutput('tasks/b1.output', 'b1')).toEqual(MISSING)
    expect(await readBackgroundTaskOutput(join(tasks, '..output'), '.')).toEqual(MISSING)
  })

  it('refuses a log that links out of the tasks folder', async (context) => {
    writeFileSync(join(root, 'secret.txt'), 'secret')
    try {
      symlinkSync(join(root, 'secret.txt'), join(tasks, 'b1.output'))
    } catch {
      // Windows without symlink privilege cannot set up the case.
      context.skip()
    }
    expect(await readBackgroundTaskOutput(join(tasks, 'b1.output'), 'b1')).toEqual(MISSING)
  })

  it('serves the end of a long log from a whole line, without escapes', async () => {
    const lines = Array.from({ length: 4000 }, (_, i) => `\u001b[32mline ${i}\u001b[0m`)
    writeFileSync(join(tasks, 'b1.output'), `${lines.join('\n')}\n`)

    const read = await readBackgroundTaskOutput(join(tasks, 'b1.output'), 'b1')

    expect(read).toMatchObject({
      status: 'read',
      truncated: true,
      text: expect.stringMatching(/^line \d+\n[^]*\nline 3999\n$/)
    })
  })

  it('keeps the end of a log that is one very long line', async () => {
    writeFileSync(join(tasks, 'b1.output'), `${'é'.repeat(40_000)}end\n`)

    const read = await readBackgroundTaskOutput(join(tasks, 'b1.output'), 'b1')

    expect(read).toMatchObject({
      status: 'read',
      truncated: true,
      text: expect.stringMatching(/^é+end\n$/)
    })
  })

  it('sends a log again only once it has grown', async () => {
    const path = join(tasks, 'b1.output')
    writeFileSync(path, 'one\n')
    const first = await readBackgroundTaskOutput(path, 'b1')
    const revision = first.status === 'read' ? first.revision : undefined

    expect(await readBackgroundTaskOutput(path, 'b1', revision)).toEqual({ status: 'unchanged' })
    writeFileSync(path, 'one\ntwo\n')
    expect(await readBackgroundTaskOutput(path, 'b1', revision)).toMatchObject({
      status: 'read',
      text: 'one\ntwo\n'
    })
  })
})
