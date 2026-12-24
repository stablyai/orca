import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { writeVisibleDialogueFiles } from './visible-dialogue-file'
import { requirePrivateDialogueOutput } from './private-dialogue-output'

const exec = promisify(execFile)
const snapshot = {
  schema: 'orca-visible-dialogue/v2',
  origin: {
    method: 'orca-pi-linear-history/v1',
    coverage: 'present-linear-visible',
    historical_deletions: 'unknown',
    non_visible_journal_integrity: 'not_verified'
  },
  rows: [
    [1, 0, 'one', 'user', 'first fixture', null, false],
    [2, 0, 'two', 'assistant', 'second fixture', null, false]
  ],
  manifest: {
    complete: true,
    source_count: 2,
    visible_count: 2,
    visible_sha256: 'visible-fixture',
    source_sha256: 'source-fixture',
    captured_at: 'fixture'
  }
}

async function acl(path: string, shared: boolean) {
  if (process.platform !== 'win32') {
    return
  }
  const system = process.env.SystemRoot ?? ''
  const script = `
$ErrorActionPreference = 'Stop'
$s = [Security.Principal.WindowsIdentity]::GetCurrent().User
$a = New-Object Security.AccessControl.DirectorySecurity
$a.SetOwner($s)
$a.SetAccessRuleProtection($true, $false)
$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($s,'FullControl','ObjectInherit,ContainerInherit','None','Allow')))
if ($env:FIXTURE_SHARED -eq '1') {
  $world = New-Object Security.Principal.SecurityIdentifier('S-1-1-0')
  $a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($world,'ReadAndExecute','ObjectInherit,ContainerInherit','None','Allow')))
}
[IO.Directory]::SetAccessControl($env:FIXTURE_PRIVATE_DIR, $a)
`
  await exec(
    join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')
    ],
    {
      env: { SystemRoot: system, FIXTURE_PRIVATE_DIR: path, FIXTURE_SHARED: shared ? '1' : '0' }
    }
  )
}

describe('private dialogue artifact pair', () => {
  it('refuses a shared parent before creation and rolls back only the new file on collision', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-dialogue-output-fixture-')))
    try {
      const shared = join(root, 'shared')
      await mkdir(shared, { mode: 0o755 })
      await acl(shared, true)
      const bad = join(shared, 'blocked.json')
      await expect(writeVisibleDialogueFiles(bad, snapshot)).rejects.toThrow(
        'existing private parent'
      )
      await expect(readFile(bad)).rejects.toMatchObject({ code: 'ENOENT' })

      const privateParent = join(root, 'private')
      await mkdir(privateParent, { mode: 0o700 })
      await acl(privateParent, false)
      const collided = join(privateParent, 'collision.json')
      await writeFile(`${collided}.receipt.json`, 'existing fixture', { mode: 0o600 })
      await expect(writeVisibleDialogueFiles(collided, snapshot)).rejects.toMatchObject({
        code: 'EEXIST'
      })
      await expect(readFile(collided)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(`${collided}.receipt.json`, 'utf8')).toBe('existing fixture')

      const badText = join(privateParent, 'invalid-content.json')
      const fakePattern = ['hvs', 'Z'.repeat(24)].join('.')
      for (const text of [fakePattern, `h\0${fakePattern.slice(1)}`]) {
        const badSnapshot = {
          ...snapshot,
          rows: [[1, 0, 'one', 'user', text, null, false], snapshot.rows[1]]
        }
        await expect(writeVisibleDialogueFiles(badText, badSnapshot)).rejects.toThrow(
          'redaction fixed point'
        )
        await expect(readFile(badText)).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(readFile(`${badText}.receipt.json`)).rejects.toMatchObject({ code: 'ENOENT' })
      }

      const output = join(privateParent, 'fresh.json')
      await writeVisibleDialogueFiles(output, snapshot)
      await requirePrivateDialogueOutput(output, false)
      await requirePrivateDialogueOutput(`${output}.receipt.json`, false)
      const before = await readFile(output)
      await expect(writeVisibleDialogueFiles(output, snapshot)).rejects.toMatchObject({
        code: 'EEXIST'
      })
      expect(await readFile(output)).toEqual(before)
    } finally {
      await rm(root, { recursive: true })
    }
  }, 25000)
})
