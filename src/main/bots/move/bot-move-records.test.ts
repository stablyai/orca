import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { openMovedCards } from './bot-move-records'

// Passed over, the cards would stay the old computer's for good: nothing asks for them again.
it('fails, to be tried again, while this computer cannot say its id', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-move-records-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const opened: string[] = []
  const store = { openMovedCards: async (_bot: string, host: string) => void opened.push(host) }
  const botItems = { existingStore: async () => store, eachCardDrain: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the step only opens cards and tells the drains
  const items = botItems as unknown as Parameters<typeof openMovedCards>[0]
  const open = () => openMovedCards(items, 'b')
  const file = join(root, 'not-a-folder')
  writeFileSync(file, '')
  installFakeAppEnvironment({ getPath: () => join(file, 'profile') })
  initOrcaProfilePaths()
  await expect(open()).rejects.toThrow('bot_move_no_host')
  installFakeAppEnvironment({ getPath: () => root })
  initOrcaProfilePaths()
  await open()
  expect(opened).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)])
})
