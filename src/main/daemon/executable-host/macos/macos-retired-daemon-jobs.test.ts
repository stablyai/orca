import * as processHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { macDaemonJobLabel } from './macos-daemon-job-label'
import { listMacDaemonJobsForUninstall } from './macos-retired-daemon-jobs'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof processHost>()),
  spawnProcess: vi.fn()
}))

const { spawnProcess } = await vi.importActual<typeof processHost>('@orca/process-host')

it('bounds the launchd snapshot after filtering unrelated rows, including other profiles', async () => {
  const label = macDaemonJobLabel('current', 73, 'relay')
  const other = macDaemonJobLabel('other', 73)
  const list = (rows: string) => {
    vi.mocked(processHost.spawnProcess).mockImplementationOnce(() => {
      const child = spawnProcess({
        program: process.execPath,
        args: ['-e', 'process.stdin.pipe(process.stdout)']
      })
      child.stdin.write(`-\t0\t${other}\n`.repeat(4000))
      child.stdin.write(`42\t0\t${'x'.repeat(200000)}\n`)
      child.stdin.write(rows)
      return child
    })
    return listMacDaemonJobsForUninstall('current')
  }
  await expect(list('')).resolves.toEqual([])
  await expect(list(`42\t0\t${label}`)).resolves.toEqual([
    { service: `gui/${process.getuid?.()}/${label}`, pid: 42, protocol: 73, suffix: 'relay' }
  ])
  await expect(list(`42\t0\t${label}\n`.repeat(4000))).rejects.toThrow('Could not inspect')
})
