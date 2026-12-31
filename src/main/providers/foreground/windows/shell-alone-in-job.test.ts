import { expect, it } from 'vitest'
import { isWindowsShellAloneInJob } from './shell-alone-in-job'

// Guards against closing, or moving a project away from, a program that still runs inside a WSL distro.
const SHELL = 4_100
const STORE_ALIAS = 'C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps\\wsl.exe'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

const table = (name: string) => async () => [
  { pid: 900, ppid: 1, name: 'orca.exe', creationTimeMs: 1_000 },
  { pid: SHELL, ppid: 900, name, creationTimeMs: 2_000 }
]

it.each([
  ['a Store-alias wsl.exe', STORE_ALIAS, 'wsl.exe', false, false],
  ['a Store-alias wsl.exe judged by the job alone', STORE_ALIAS, 'wsl.exe', true, false],
  ['a wsl.exe whose spawn path is unknown', '', 'wsl.exe', false, false],
  ['an idle PowerShell', POWERSHELL, 'powershell.exe', false, true],
  ['an idle PowerShell judged by the job alone', POWERSHELL, 'powershell.exe', true, true]
])('judges a job holding only %s', async (_, shellPath, image, jobMembershipOnly, alone) => {
  await expect(
    isWindowsShellAloneInJob(
      SHELL,
      shellPath,
      new Set([SHELL]),
      table(image),
      undefined,
      jobMembershipOnly
    )
  ).resolves.toBe(alone)
})

it('does not call wsl.exe alone once a detached leftover is set aside', async () => {
  const rows = [...(await table('wsl.exe')()), { pid: 5_000, ppid: 77, name: 'node.exe' }]
  await expect(
    isWindowsShellAloneInJob(
      SHELL,
      STORE_ALIAS,
      new Set([SHELL, 5_000]),
      async () => rows,
      async () => new Set([SHELL])
    )
  ).resolves.toBe(false)
})
