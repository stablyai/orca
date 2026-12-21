import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const policy = `
$ErrorActionPreference = 'Stop'
$p = $env:ORCA_DIALOGUE_OUTPUT_CHECK
$attrs = [IO.File]::GetAttributes($p)
if ($attrs -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
$directory = ($attrs -band [IO.FileAttributes]::Directory)
$a = if ($directory) { [IO.Directory]::GetAccessControl($p) } else { [IO.File]::GetAccessControl($p) }
$s = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$t = [Security.Principal.SecurityIdentifier]
if ($a.GetOwner($t).Value -ne $s -or ($directory -and !$a.AreAccessRulesProtected)) { exit 1 }
$r = @($a.GetAccessRules($true, $true, $t))
if (!$r.Count -or @($r | Where-Object {
  $_.IdentityReference.Value -ne $s -or $_.AccessControlType -ne 'Allow'
}).Count) { exit 1 }
if ($directory -and !@($r | Where-Object {
  ($_.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -and
  (($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl)
}).Count) { exit 1 }
`

export async function requirePrivateDialogueOutput(
  path: string,
  directory: boolean
): Promise<void> {
  try {
    const seen = await lstat(path)
    const canonicalize = (name: string) =>
      process.platform === 'win32' ? name.toLowerCase() : name
    if (
      !(directory ? seen.isDirectory() : seen.isFile()) ||
      seen.isSymbolicLink() ||
      canonicalize(await realpath(path)) !== canonicalize(resolve(path))
    ) {
      throw new Error('Unsafe output pathname')
    }
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot
      if (!systemRoot) {
        throw new Error('Windows system directory unavailable')
      }
      await exec(
        join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(policy, 'utf16le').toString('base64')
        ],
        {
          windowsHide: true,
          cwd: systemRoot,
          env: { SystemRoot: systemRoot, ORCA_DIALOGUE_OUTPUT_CHECK: resolve(path) },
          timeout: 10000
        }
      )
    } else if (seen.uid !== process.getuid?.() || (seen.mode & 0o077) !== 0) {
      throw new Error('Non-private POSIX permissions')
    }
  } catch {
    throw new Error(
      'Dialogue output requires an existing private parent and owner-only file permissions.'
    )
  }
}
