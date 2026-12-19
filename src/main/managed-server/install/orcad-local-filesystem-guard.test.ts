// Run the guard's local-filesystem probe against mountinfo shapes seen in sandboxes.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

const GUARD_ARGS = {
  lockPath: '/x/launch.lock',
  pidFile: '/x/pid',
  readinessFile: '/x/ready',
  slotBootTag: 'tag',
  crossNsProbe: 'echo UNKNOWN',
  launcher: '',
  server: '',
  standalone: ''
}

/** 0 when the guard's `orcad_path_is_local` accepts `mountPoint` with this mountinfo. */
function localPathIsLocal(mountPoint: string, mountinfo: string): number {
  const commands = posixSlotLaunchGuardCommands({
    ...GUARD_ARGS,
    host: getRemoteHostPlatform('linux-x64')
  }).join(' ')
  const definition = /orcad_path_is_local\(\) \{.*?return 1; \};/u.exec(commands)?.[0]
  expect(definition).toBeDefined()
  const root = mkdtempSync(join(tmpdir(), 'orcad-local-fs-'))
  roots.push(root)
  const mountinfoPath = join(root, 'mountinfo')
  writeFileSync(mountinfoPath, `${mountinfo}\n`)
  const script =
    `stat() { if [ "$1" = -c ] && [ "$2" = %m ]; then printf '%s\\n' "$MOUNT_POINT"; else command stat "$@"; fi; }; ` +
    `${definition!.replaceAll('/proc/self/mountinfo', '"$ORCAD_MOUNTINFO"')} orcad_path_is_local /x/home`
  const result = spawnSync('/bin/sh', ['-c', script], {
    env: {
      PATH: process.env.PATH,
      MOUNT_POINT: mountPoint,
      ORCAD_MOUNTINFO: mountinfoPath
    }
  })
  expect(result.stderr.toString()).toBe('')
  return result.status ?? -1
}

describeOnPosix('local-filesystem guard for orcad data paths', () => {
  const mount = (fields: string, mountPoint = '/home/u') => `29 18 0:41 / ${mountPoint} ${fields}`

  it('accepts gVisor gofer 9p home mounts whose source is none and transport is trans=fd', () => {
    expect(
      localPathIsLocal(
        '/home/u',
        mount('rw,nosuid shared:1 - 9p none rw,trans=fd,rfdno=6,wfdno=6,aname=/,directfs')
      )
    ).toBe(0)
  })

  it.each([
    ['a network 9p source', 'rw - 9p 10.0.0.1:/export rw,trans=fd'],
    ['a 9p mount without fd transport', 'rw - 9p none rw,trans=virtio'],
    ['a 9p mount missing super options', 'rw - 9p none'],
    ['a network 9p source carrying trans=fd', 'rw - 9p //server/share rw,trans=fd']
  ])('keeps %s non-local', (_why, fields) => {
    expect(localPathIsLocal('/home/u', mount(fields))).toBe(1)
  })

  it('keeps ordinary kernel mounts local and ignores unrelated mount points', () => {
    expect(
      localPathIsLocal(
        '/home/u',
        [
          mount('rw - ext4 /dev/sda1 rw', '/'),
          mount('rw - ext4 /dev/sda2 rw'),
          mount('rw - 9p 10.0.0.1:/export rw,trans=fd', '/mnt/share')
        ].join('\n')
      )
    ).toBe(0)
  })
})
