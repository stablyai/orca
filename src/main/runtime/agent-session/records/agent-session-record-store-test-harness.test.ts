import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from './agent-session-record-store-test-harness'

it('closes a directory whose database failed to open so its root can be removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-record-store-harness-'))
  const state = join(root, 'state')
  await writeFile(state, 'blocks creation of the database directory')

  await expect(openTestAgentSessionDatabase(state)).rejects.toThrow()
  await expect(closeTestAgentSessionDatabase(state)).resolves.toBeUndefined()
  await expect(rm(root, { recursive: true })).resolves.toBeUndefined()
})
