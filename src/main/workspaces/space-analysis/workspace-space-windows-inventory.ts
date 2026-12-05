import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'

const MAX_ENTRIES = 200_000
const MAX_INVENTORY_BYTES = 1024 * 1024

// Enumerate lazily with no wildcard interpretation. The checkout path is data passed in the environment.
const DIRECTORY_ENTRIES = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$pending = [Collections.Generic.Stack[string]]::new()
$root = [IO.Path]::GetFullPath($env:ORCA_RECLAIMABLE_ROOT)
$pending.Push($root)
$count = 1
while ($pending.Count -gt 0) {
  $dir = $pending.Pop()
  if ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) { exit 3 }
  foreach ($p in [IO.Directory]::EnumerateFileSystemEntries($dir)) {
    $count += 1
    if ($count -gt ${MAX_ENTRIES}) { exit 2 }
    $attributes = [IO.File]::GetAttributes($p)
    if ($attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    if ($attributes -band [IO.FileAttributes]::Directory) {
      $pending.Push($p)
      [Console]::Write('d' + $p.Substring($root.Length).TrimStart('\\') + [char]0)
    } else {
      [Console]::Write('f' + $p.Substring($root.Length).TrimStart('\\') + [char]0)
    }
  }
}
`

export async function readWindowsWorkspaceInventory(
  path: string,
  timeoutMs: number,
  signal: AbortSignal
): Promise<string | undefined> {
  const inventory = await runProcess({
    program: windowsPowerShellPath(),
    env: { ...process.env, ORCA_RECLAIMABLE_ROOT: path },
    args: ['-NoProfile', '-NonInteractive', '-Command', DIRECTORY_ENTRIES],
    timeoutMs,
    signal,
    maxOutputBytes: MAX_INVENTORY_BYTES,
    killOnOutputLimit: true
  })
  return inventory.timedOut || inventory.outputTruncated || inventory.code !== 0
    ? undefined
    : inventory.stdout
}
