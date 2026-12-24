import { afterEach, expect, it, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../shared/secure-storage/windows-security-addon.test-fixture'
import { readWindowsDriveConnections, readWindowsDriveTarget } from './windows-drive-connections'

afterEach(() => resetWindowsSecurityLoadForTests())

it('stops waiting for a hung lookup, and starts no second one beside it', async () => {
  let answer: (shares: (string | null)[]) => void = () => undefined
  const lookup = vi.fn(
    (_letters: string) => new Promise<(string | null)[]>((resolve) => (answer = resolve))
  )
  setWindowsSecurityForTests({ ...createFakeWindowsSecurity(), driveConnectionsAsync: lookup })

  expect((await readWindowsDriveConnections(['Q'], 1)).get('Q')).toBe('unanswered')
  expect((await readWindowsDriveConnections(['Q'])).get('Q')).toBe('unanswered')
  expect(lookup).toHaveBeenCalledTimes(1)

  answer([null])
  await Promise.resolve()
  lookup.mockResolvedValue(['\\\\wsl.localhost\\Ubuntu', null])
  await vi.waitFor(async () =>
    expect([...(await readWindowsDriveConnections(['Q', 'R']))]).toEqual([
      ['Q', { share: '\\\\wsl.localhost\\Ubuntu' }],
      ['R', 'unnamed']
    ])
  )
})

it('says where a local disk leads while the lookup of a dead network drive hangs', async () => {
  let give: (shares: (string | null)[]) => void = () => undefined
  const hung = new Promise<(string | null)[]>((resolve) => (give = resolve))
  setWindowsSecurityForTests({
    ...createFakeWindowsSecurity(),
    driveConnectionsAsync: async (letters: string) => (letters === 'Q' ? hung : ['D:'])
  })
  expect((await readWindowsDriveConnections(['Q'], 1)).get('Q')).toBe('unanswered')
  await expect(readWindowsDriveTarget('D')).resolves.toBe('D:')
  give([null])
  await hung
})

it('answers an overlapping lookup once the first is done, one at a time', async () => {
  let running = 0
  const lookup = vi.fn(async (letters: string) => {
    expect(++running).toBe(1)
    await new Promise((resolve) => setImmediate(resolve))
    running -= 1
    return [...letters].map((letter) => `\\\\nas\\${letter}`)
  })
  setWindowsSecurityForTests({ ...createFakeWindowsSecurity(), driveConnectionsAsync: lookup })
  const answers = await Promise.all(
    ['Q', 'R', 'S'].map((letter) => readWindowsDriveConnections([letter]))
  )
  expect(answers.map((answer) => [...answer.values()])).toEqual([
    [{ share: '\\\\nas\\Q' }],
    [{ share: '\\\\nas\\R' }],
    [{ share: '\\\\nas\\S' }]
  ])
})
