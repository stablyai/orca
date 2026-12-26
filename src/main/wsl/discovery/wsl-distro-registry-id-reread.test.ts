import { expect, it } from 'vitest'
import {
  parseWslDistroRegistrations,
  readWslDistroRegistryId,
  readWslDistroRegistryIdShared
} from './wsl-distro-registry-id'

const GUID = '11111111-2222-3333-4444-555555555555'
const LXSS_DUMP =
  `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{${GUID}}\r\n` +
  '    DistributionName    REG_SZ    Ubuntu\r\n    Version    REG_DWORD    0x2\r\n\r\n'

it('asks the registry again when the first read ran past its limit', async () => {
  const answers = [
    { code: null, stdout: '' },
    { code: 0, stdout: LXSS_DUMP }
  ]
  expect(
    await readWslDistroRegistryId('Ubuntu', async () => answers.shift() ?? { code: 1, stdout: '' })
  ).toBe(GUID)
})

it('does not hand a failed read to the next caller', async () => {
  const answers = [null, GUID]
  const read = async () => answers.shift() ?? null
  expect(await readWslDistroRegistryIdShared('Debian', () => 0, read)).toBeNull()
  expect(await readWslDistroRegistryIdShared('Debian', () => 0, read)).toBe(GUID)
})

it('tells WSL 1 from WSL 2 by the VM flag, not by the disk format', () => {
  const entry = (id: string, distro: string, values: string): string =>
    `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{${id}}\r\n` +
    `    DistributionName    REG_SZ    ${distro}\r\n    Version    REG_DWORD    0x2\r\n${values}\r\n`
  const dump =
    entry('11111111-2222-3333-4444-555555555551', 'One', '    Flags    REG_DWORD    0x7\r\n') +
    entry('11111111-2222-3333-4444-555555555552', 'Two', '    Flags    REG_DWORD    0xf\r\n') +
    entry('11111111-2222-3333-4444-555555555553', 'Unsaid', '')
  expect(parseWslDistroRegistrations(dump).map(({ distro, version }) => [distro, version])).toEqual(
    [
      ['One', 1],
      ['Two', 2],
      ['Unsaid', null]
    ]
  )
})
