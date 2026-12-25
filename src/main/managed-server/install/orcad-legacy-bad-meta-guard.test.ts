// A legacy slot whose data-root probe answers BAD_META: the guard says which branch refused, so
// only the one that can pass by itself (a local orcad.lock, once old with a dead holder) retries.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { orcadLaunchBlockClearsItself } from '../activation/orcad-launch-blocked'
import { posixSlotLaunchGuardCommands } from './orcad-remote-pid-marker'

// The host's stat flavor must match this machine's; the U: branch is the same on both.
const host = getRemoteHostPlatform(process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x64')
const legacyProbe = posixSlotLaunchGuardCommands({
  host,
  lockPath: '/x/launch.lock',
  pidFile: '/x/pid',
  readinessFile: '/x/ready',
  slotBootTag: 'tag',
  crossNsProbe: 'echo BAD_META',
  launcher: '',
  server: '',
  standalone: ''
}).find((command) => command.includes('BAD_META) orcad_rfile_ready'))

/** Runs the legacy probe arm with stubbed host checks; prints the abort's reason, if any. */
function refusal(dir: string, lock: 'none' | 'local' | 'remote'): string {
  const lockFile = join(dir, 'orcad.lock')
  if (lock !== 'none') {
    writeFileSync(lockFile, '{}')
  }
  const stubs = [
    'orcad_guard_abort() { printf "%s" "$1"; exit 1; };',
    'orcad_ns_probe_fn() { echo BAD_META; }; orcad_rfile_ready() { return 1; };',
    `orcad_path_is_local() { [ "$1" != '${lockFile}' ] || [ '${lock}' = local ]; };`,
    // The lock is young and its holder lives: this run refuses either way.
    'orcad_inst_lock_dead() { return 1; };',
    `orcad_pb=; orcad_pns=; orcad_need_reboot_check=; orcad_bt=1;`,
    `orcad_inst_lock='${lockFile}'; orcad_meta_file='${join(dir, 'meta.json')}';`
  ].join(' ')
  writeFileSync(join(dir, 'meta.json'), '{}')
  return spawnSync('/bin/sh', ['-c', `${stubs} ${legacyProbe}`], { encoding: 'utf8' }).stdout
}

describe.skipIf(process.platform === 'win32')('the legacy BAD_META launch check', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orcad-bad-meta-'))
    dirs.push(dir)
    return dir
  }

  it('names the local-lock branch, the one that can pass by itself', () => {
    expect(legacyProbe).toBeDefined()
    const reason = refusal(tempDir(), 'local')
    expect(reason).toBe('U:BAD_META:LOCK')
    expect(orcadLaunchBlockClearsItself(reason)).toBe(true)
  })

  it.each([
    ['a lock on another filesystem', 'remote'],
    ['no lock and metadata newer than this boot', 'none']
  ] as const)('keeps %s lasting', (_label, lock) => {
    const reason = refusal(tempDir(), lock)
    expect(reason).toBe('U:BAD_META')
    expect(orcadLaunchBlockClearsItself(reason)).toBe(false)
  })
})
