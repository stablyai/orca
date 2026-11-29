import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { setLoginMeta } from './claude-rotation-login-meta'
import { folder, removeTempRoots, setup } from './claude-rotation-swap.test-fixtures'

afterEach(removeTempRoots)

it("updates a folder's account details when the other folder has no .claude.json", async () => {
  const { folders } = setup(['a', 'b'])
  const a = folder(folders, 'a')
  const b = folder(folders, 'b')
  rmSync(b.stateFile)
  const accountB = { accountUuid: 'bbbbbbbb-0000', emailAddress: 'b@example.test' }
  expect(await setLoginMeta(a, b, accountB, { accountUuid: 'aaaaaaaa-0000' })).toBe('ok')
  const stateA = JSON.parse(readFileSync(a.stateFile, 'utf8'))
  expect(stateA.oauthAccount).toEqual(accountB)
  expect(stateA.projects).toEqual({ '/work/a': {} })
  // A missing file is never created.
  expect(existsSync(b.stateFile)).toBe(false)
})

it.skipIf(process.platform === 'win32')(
  'reports a .claude.json it cannot look at instead of skipping it',
  async () => {
    const { folders } = setup(['a', 'b'])
    const b = folder(folders, 'b')
    // A path through a file fails with ENOTDIR, not ENOENT, as one without permission would.
    const a = { ...folder(folders, 'a'), stateFile: join(b.stateFile, '.claude.json') }
    const accountB = { accountUuid: 'bbbbbbbb-0000' }
    expect(await setLoginMeta(a, b, accountB, { accountUuid: 'aaaaaaaa-0000' })).toMatch(/^error_/)
  }
)
