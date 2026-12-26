import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

// The launch guard's reboot proof needs the slot files on a filesystem whose mtime it can trust.
// #76514: a Kata/pod virtiofs home (fstype virtiofs, source none) failed the Linux local-path
// test, which permanently blocked relaunch with F:REFUSED on hosts without a machine ID.

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

const HOST = getRemoteHostPlatform('linux-x64')

/** Just the `orcad_path_is_local` definition the Linux guard emits, out of its surrounding mutex script. */
function linuxPathIsLocal(): string {
  const command = posixSlotLaunchGuardCommands({
    host: HOST,
    lockPath: '/x/launch.lock',
    pidFile: '/x/pid',
    readinessFile: '/x/ready',
    slotBootTag: 'tag',
    crossNsProbe: 'echo UNKNOWN',
    launcher: '',
    server: '',
    standalone: ''
  }).find((line) => line.includes('orcad_path_is_local() {'))
  expect(command).toBeDefined()
  const definition = /orcad_path_is_local\(\) \{.*?return 1; \};/u.exec(command!)?.[0]
  expect(definition).toBeDefined()
  return definition!
}

/**
 * Run the emitted `orcad_path_is_local` in /bin/sh against a pod-style mount table
 * whose /home/dev entry reports `fstype source`.
 */
function pathIsLocal(fstype: string, source: string): number {
  const root = mkdtempSync(join(tmpdir(), 'orcad-localfs-'))
  roots.push(root)
  const mountTable = join(root, 'mountinfo')
  writeFileSync(mountTable, `36 30 0:34 / /home/dev rw,nosuid - ${fstype} ${source}\n`)
  const definition = linuxPathIsLocal().replaceAll(
    '/proc/self/mountinfo',
    JSON.stringify(mountTable)
  )
  // BSD stat spells the mount-point read differently; report the pod's home mount so this stays offline.
  const statShim = `stat() { if [ "$2" = %m ]; then printf '%s\\n' '/home/dev'; return 0; fi; command stat "$@"; }; `
  const result = spawnSync(
    '/bin/sh',
    ['-c', `${statShim}${definition} orcad_path_is_local "/home/dev"`],
    { encoding: 'utf8' }
  )
  expect(result.stderr).toBe('')
  return result.status ?? -1
}

describeOnPosix('the Linux local-path test', () => {
  it('accepts a virtiofs home even when its source is none (#76514)', () => {
    expect(pathIsLocal('virtiofs', 'none')).toBe(0)
  })

  it('keeps ext4 local', () => {
    expect(pathIsLocal('ext4', '/dev/vda1')).toBe(0)
  })

  it('keeps a device-backed fuseblk local', () => {
    expect(pathIsLocal('fuseblk', '/dev/sda1')).toBe(0)
  })

  it('still refuses a host-sourced fuseblk', () => {
    expect(pathIsLocal('fuseblk', 'none')).toBe(1)
  })

  it('still refuses network filesystems', () => {
    expect(pathIsLocal('nfs4', 'server:/export')).toBe(1)
    expect(pathIsLocal('cifs', '//host/share')).toBe(1)
    expect(pathIsLocal('9p', 'none')).toBe(1)
  })

  it('fast-paths a pre-boot marker only on machine-exclusive filesystems (#76557)', () => {
    const command = posixSlotLaunchGuardCommands({
      host: HOST,
      lockPath: '/x/launch.lock',
      pidFile: '/x/pid',
      readinessFile: '/x/ready',
      slotBootTag: 'tag',
      crossNsProbe: 'echo BUSY',
      launcher: '',
      server: '',
      standalone: ''
    }).find((line) => line.includes('orcad_local_reboot=0;'))
    expect(command).toBeDefined()
    const stubs =
      // Machine-exclusive vs shareable is decided by the mount-derived fstype the guard reads.
      'orcad_path_is_local() { orcad_fstype=$ORCAD_TEST_FSTYPE; return 0; }; ' +
      'orcad_guard_abort() { exit 1; }; ' +
      'orcad_ns_probe_fn() { echo BUSY; }; ' +
      // The guard reads the mtime with stat -c %Y on Linux; report the pre-boot epoch so this stays offline.
      `stat() { if [ "$2" = %Y ]; then printf '%s\\n' '946684800'; return 0; fi; command stat "$@"; }; `
    const drive = (fstype: string, markerMachine: string, localMachine?: string): number => {
      const root = mkdtempSync(join(tmpdir(), 'orcad-reboot-'))
      roots.push(root)
      const pidFile = join(root, 'pid')
      writeFileSync(`${pidFile}-boot`, `linux:oldboot\n${markerMachine}\n`)
      utimesSync(`${pidFile}-boot`, new Date(946684800000), new Date(946684800000))
      const script =
        `${stubs}ORCAD_TEST_FSTYPE=${fstype}; ` +
        `orcad_pid=${JSON.stringify(pidFile)}; ` +
        `orcad_pm_boot_file=${JSON.stringify(`${pidFile}-boot`)}; ` +
        `orcad_bt=$(($(date +%s) + 3600)); ` +
        `${localMachine ? `orcad_lmid=${localMachine}; ` : ''}` +
        `${command!}`
      const result = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
      return result.status ?? -1
    }
    // A pre-boot marker on a machine-exclusive fs is still proven by mtime alone.
    expect(drive('ext4', 'mid-other')).toBe(0)
    // A virtiofs export may be shared across guests: mtime alone must not pass; the guard stays closed.
    expect(drive('virtiofs', 'mid-other')).toBe(1)
    // The same machine coming back after a reboot keeps its fast path even on a shared export.
    expect(drive('virtiofs', 'mid-same', 'mid-same')).toBe(0)
  })
})
