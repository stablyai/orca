import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFsPromises from 'node:fs/promises'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ActiveViewPreference, getActiveViewPreferenceFile } from './active-view-preference'

// windows-retry-file-operations imports the named rename binding, so it must be mocked at the module.
const renameMock = vi.hoisted(() => ({ fn: vi.fn<typeof NodeFsPromises.rename>() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  renameMock.fn.mockImplementation(actual.rename)
  return { ...actual, rename: renameMock.fn }
})

const eperm = (): Error =>
  Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })

describe('ActiveViewPreference', () => {
  let dir: string
  let dataFile: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-active-view-'))
    dataFile = join(dir, 'orca-data.json')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    renameMock.fn.mockClear()
    rmSync(dir, { recursive: true, force: true })
  })

  // #53166: a transient Windows sharing violation on the only publish attempt lost the view at quit.
  it('publishes the quit flush through a transient Windows rename EPERM', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    renameMock.fn.mockRejectedValueOnce(eperm())
    const preference = new ActiveViewPreference(dataFile, 'terminal')

    preference.set('settings')
    await preference.flushAsync()

    expect(JSON.parse(readFileSync(getActiveViewPreferenceFile(dataFile), 'utf8'))).toEqual({
      activeView: 'settings'
    })
    expect(renameMock.fn).toHaveBeenCalledTimes(2)
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })
})
