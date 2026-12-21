import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { promoteStagedRemoteInstallCommand } from './orcad-remote-stage-commands'

const hasAclTools = process.platform === 'linux' && spawnSync('setfacl', ['--version']).status === 0

it.skipIf(!hasAclTools)(
  'WSL repair inherits a restrictive destination ACL throughout a new subtree',
  () => {
    const slot = mkdtempSync(join(tmpdir(), "orca 'acl-"))
    try {
      const owner = { fileName: '.orca-fence-owner', token: 'repair' }
      const stageName = '.stage-repair'
      const payload = join(slot, stageName, 'payload')
      const parent = join(slot, 'existing')
      const path = join('existing', 'new', 'nested')
      mkdirSync(join(slot, '.install-lock'))
      writeFileSync(join(slot, '.install-lock', owner.fileName), owner.token)
      mkdirSync(parent)
      execFileSync('setfacl', ['-m', 'd:u::rwx,d:g::---,d:o::---', parent])
      mkdirSync(join(payload, path), { recursive: true })
      execFileSync('chmod', ['-R', '755', payload])
      writeFileSync(join(payload, path, 'file'), 'verified')
      const command = promoteStagedRemoteInstallCommand(
        slot,
        stageName,
        '.install-complete',
        owner,
        payload
      )
      execFileSync('/bin/sh', ['-c', `umask 022; ${command}`])
      expect(readFileSync(join(slot, path, 'file'), 'utf8')).toBe('verified')
      const probe = join(slot, path, 'probe')
      execFileSync('sh', ['-c', 'umask 022; mkdir "$1"', 'sh', probe])
      for (const dir of [join(parent, 'new'), join(slot, path), probe]) {
        expect(statSync(dir).mode & 0o777).toBe(0o700)
      }
    } finally {
      rmSync(slot, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'rollback removes partial directory copies before restoring the old marker',
  () => {
    const slot = mkdtempSync(join(tmpdir(), 'orca-partial-'))
    try {
      const owner = { fileName: '.orca-fence-owner', token: 'repair' }
      const stage = '.stage-repair'
      const payload = join(slot, stage, 'payload')
      mkdirSync(join(slot, '.install-lock'))
      writeFileSync(join(slot, '.install-lock', owner.fileName), owner.token)
      writeFileSync(join(slot, '.install-complete'), '')
      mkdirSync(join(payload, 'new'), { recursive: true })
      writeFileSync(join(payload, 'new', 'file'), 'verified')
      const command = promoteStagedRemoteInstallCommand(
        slot,
        stage,
        '.install-complete',
        owner,
        payload
      )
      const partialMove = `mv() {
      if [ "$3" = "$slot/new" ]; then
        mkdir "$3" && printf partial > "$3/file"
        return 1
      fi
      command mv "$@"
    }`
      const result = spawnSync('/bin/sh', ['-c', `${partialMove}\n${command}`])
      expect(result.status).toBe(1)
      expect(existsSync(join(slot, '.install-complete'))).toBe(true)
      expect(existsSync(join(slot, 'new'))).toBe(false)
      expect(readFileSync(join(slot, stage, '.rb/added/new/file'), 'utf8')).toBe('partial')
    } finally {
      rmSync(slot, { recursive: true, force: true })
    }
  }
)
