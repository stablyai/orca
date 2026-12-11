import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createBotWorkspaceStore } from './bot-workspace-store'

const TARGET = {
  target: {
    runId: 'cbr_0123456789abcdef01234567',
    workspaceId: 'cbw_0123456789abcdef01234567'
  },
  owner: 'user_1/org_a'
}
let dir = ''
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('bot workspace store', () => {
  it('keeps opened workspaces across a restart and forgets ended ones', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bot-ws-'))
    await createBotWorkspaceStore(dir).set('sbx_1', TARGET)
    expect([...(await createBotWorkspaceStore(dir).load())]).toEqual([['sbx_1', TARGET]])
    await createBotWorkspaceStore(dir).set('sbx_1', null)
    expect((await createBotWorkspaceStore(dir).load()).size).toBe(0)
  })

  it('keeps a kept old disk’s sandbox in its target (open_saved_work)', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bot-ws-'))
    const saved = { ...TARGET, target: { ...TARGET.target, sandboxId: 'sbx_old' } }
    await createBotWorkspaceStore(dir).set('sbx_old', saved)
    expect([...(await createBotWorkspaceStore(dir).load())]).toEqual([['sbx_old', saved]])
  })

  it('drops entries that are not ids', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bot-ws-'))
    await writeFile(
      join(dir, 'cloud-bot-workspaces.json'),
      JSON.stringify({
        sbx_1: TARGET,
        '../x': TARGET,
        sbx_2: { target: { runId: 'nope' }, owner: 'x' }
      })
    )
    expect([...(await createBotWorkspaceStore(dir).load()).keys()]).toEqual(['sbx_1'])
    expect(await readFile(join(dir, 'cloud-bot-workspaces.json'), 'utf8')).toContain('../x')
  })
})
