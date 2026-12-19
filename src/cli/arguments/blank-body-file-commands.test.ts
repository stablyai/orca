import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

// Every --<flag>-file goes through readTextOrFileFlag, so a failed pipe must not write an empty body anywhere.
describe('a blank --<flag>-file is refused before any write', () => {
  let cwd: string

  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'orca-blank-body-'))
    await writeFile(join(cwd, 'blank.md'), ' \n')
  })

  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true })
  })

  it.each([
    ['orchestration send', 'body', { to: 'term_peer' }],
    ['orchestration task-create', 'spec', {}],
    ['bot item add', 'description', { title: 'Fixture' }],
    ['bot item set', 'description', { id: 'item_1' }],
    ['bot item set', 'done-means', { id: 'item_1' }],
    ['bot item comment', 'text', { id: 'item_1' }],
    ['bot item cancel', 'reason', { id: 'item_1' }],
    ['gmail draft', 'body', {}],
    ['gmail draft', 'html', {}],
    ['calendar update', 'body', { ref: 'event_1' }],
    ['docs create', 'body', { title: 'Fixture' }],
    ['linear comment add', 'body', { id: 'ENG-1' }],
    ['jira comment add', 'body', { key: 'ENG-1' }]
  ])('%s --%s-file', async (command, flag, extraFlags: Record<string, string>) => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('no RPC expected'))

    await expect(
      dispatch(command.split(' '), {
        flags: new Map([...Object.entries(extraFlags), [`${flag}-file`, 'blank.md']]),
        client,
        cwd,
        json: true
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: `Missing --${flag}: blank.md is empty`
    })
    expect(call).not.toHaveBeenCalled()
  })
})
