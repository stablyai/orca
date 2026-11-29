import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CursorHookService } from './hook-service'
import { getWindowsCursorWrapperScriptPath } from './hook-script'

const { homedir } = vi.hoisted(() => ({ homedir: vi.fn<() => string>() }))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof NodeOs>()),
  homedir
}))

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-cursor-hooks-'))
  homedir.mockReturnValue(home)
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})

it('keeps a pending installation from re-enabling removed hooks', async () => {
  const service = new CursorHookService()
  const installing = service.install()
  service.remove()
  await installing
  expect(service.getStatus().managedHooksPresent).toBe(false)
  expect((await service.install()).managedHooksPresent).toBe(true)
})

it('restores a missing prompt wrapper only when the managed core exists', async () => {
  const service = new CursorHookService()
  const wrapper = getWindowsCursorWrapperScriptPath('beforeSubmitPrompt')
  await service.refreshManagedScripts()
  await expect(readFile(wrapper)).rejects.toMatchObject({ code: 'ENOENT' })
  await service.install()
  const installed = await readFile(wrapper)
  await rm(wrapper)
  await service.refreshManagedScripts()
  expect(await readFile(wrapper)).toEqual(installed)
})
