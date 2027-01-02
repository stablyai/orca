// A wrong CLEAR lets two servers write one profile, so both copies of the check must keep a doubtful owner.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readlinkSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildPosixOwnerAdmissionProbeScript } from '../../../../src/main/managed-server/activation/orcad-initial-activation-admission'
import { ORCAD_LOCK_FILE_NAME } from '../../../../src/main/orcad/instance-lock/orcad-instance-lock'
import { runOrcadInternalOwnerAdmission } from './orcad-internal-remote-probes'

it.runIf(process.platform === 'linux')(
  'lets go of an owner only when its number was given to another process',
  () => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'orcad-owner-admission-'))
    const lockPath = join(dataRoot, ORCAD_LOCK_FILE_NAME)
    const runtimePath = join(dataRoot, 'orca-runtime.json')
    const owners = JSON.stringify([
      { name: ORCAD_LOCK_FILE_NAME, path: lockPath },
      { name: 'orca-runtime.json', path: runtimePath }
    ])
    const other = spawn('sleep', ['60'])
    const bootAt = Number(/^btime (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]) * 1000
    const own = readFileSync(`/proc/${String(other.pid)}/stat`, 'utf8')
      .split(') ')[1]
      .split(' ')
    const ownTicks = own[19]
    const gone = {
      pid: other.pid,
      machineIdentity: readFileSync('/etc/machine-id', 'utf8').trim(),
      bootId: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
      linuxPidNs: readlinkSync('/proc/self/ns/pid').slice('pid:'.length),
      linuxStartTicks: '1',
      startedAtMs: bootAt + 10,
      acquiredAt: new Date(Date.now() - 20 * 60_000).toISOString()
    }
    const live = {
      ...gone,
      linuxStartTicks: ownTicks,
      startedAtMs: bootAt + Number(ownTicks) * 10
    }
    const verdicts = (record, refreshedMinutesAgo) => {
      writeFileSync(lockPath, JSON.stringify(record))
      const at = Date.now() / 1000 - refreshedMinutesAgo * 60
      utimesSync(lockPath, at, at)
      const script = spawnSync(
        process.execPath,
        ['-e', buildPosixOwnerAdmissionProbeScript(), owners],
        { encoding: 'utf8' }
      )
      // The Bun server's built-in copy of the script.
      const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      runOrcadInternalOwnerAdmission(owners)
      const builtIn = String(written.mock.calls[0]?.[0])
      written.mockRestore()
      return [script.stdout, builtIn].map((output) => output.split(' ')[0].trim())
    }
    try {
      expect(verdicts(gone, 10)).toEqual(['CLEAR', 'CLEAR'])
      const kept = [
        ['refreshed lately', gone, 1],
        ['refreshed in the future', gone, -10],
        ['paused for longer than the window', live, 10],
        ['clock set since', { ...gone, startedAtMs: bootAt - 60_000 }, 10],
        ['another namespace', { ...gone, linuxPidNs: '1' }, 10],
        ['no start time', { ...gone, linuxStartTicks: undefined }, 10],
        ['odd start time', { ...gone, linuxStartTicks: 1 }, 10],
        ['no clock time', { ...gone, startedAtMs: null }, 10],
        ['no lock time', { ...gone, acquiredAt: undefined }, 10],
        ['odd lock time', { ...gone, acquiredAt: 7 }, 10],
        ['no namespace', { ...gone, linuxPidNs: undefined }, 10],
        ['no boot', { ...gone, bootId: undefined }, 10],
        ['no machine', { ...gone, machineIdentity: undefined }, 10]
      ]
      for (const [name, record, minutes] of kept) {
        expect([name, ...verdicts(record, minutes)]).toEqual([name, 'LIVE', 'LIVE'])
      }
      // A server that had been serving leaves this file too, with nothing but its number in it.
      const writeRuntimeFile = (pid, minutesAgo) => {
        writeFileSync(runtimePath, JSON.stringify({ pid }))
        const at = Date.now() / 1000 - minutesAgo * 60
        utimesSync(runtimePath, at, at)
      }
      writeRuntimeFile(other.pid, 10)
      expect(verdicts(gone, 10)).toEqual(['CLEAR', 'CLEAR'])
      expect(verdicts(live, 10)).toEqual(['LIVE', 'LIVE'])
      writeRuntimeFile(other.pid, 0)
      expect(verdicts(gone, 10)).toEqual(['LIVE', 'LIVE'])
      writeRuntimeFile(process.pid, 10)
      expect(verdicts(gone, 10)).toEqual(['LIVE', 'LIVE'])
    } finally {
      other.kill()
      rmSync(dataRoot, { recursive: true, force: true })
    }
  },
  60_000
)
