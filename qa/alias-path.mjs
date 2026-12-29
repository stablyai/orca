// The Store alias of wsl.exe first on the search path. Orca puts folders of the saved path back in their saved order,
// so the saved machine path must name the alias folder first. Only on a throwaway GitHub runner.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
export function aliasFirst() {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Error('SETUP: not a GitHub-hosted runner')
  const dir = join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps')
  const look = `$f={param($v)$i=0;(@($v -split ';'|?{$_}|%{$i++;$d=[Environment]::ExpandEnvironmentVariables($_);if($d -match '\\\\WindowsApps\\\\?$'){"#$i WindowsApps"}elseif($d -match '\\\\System32\\\\?$'){"#$i System32"}}) -join ', ')+" of $i"};$s=(& $f ([Environment]::GetEnvironmentVariable('Path','Machine')))+' | '+(& $f ([Environment]::GetEnvironmentVariable('Path','User')));`
  const ps = (code) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';" + code, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 60000 }).trim()
  console.log(`ALIAS PATH the alias exists ${existsSync(dir)}; saved (machine | user) as the runner has it: ` + ps(look + '$s'))
  ps(`$k=[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',$true);$v=$k.GetValue('Path','','DoNotExpandEnvironmentNames');$k.SetValue('Path','${dir};'+$v,'ExpandString');$k.Close()`)
  console.log('ALIAS PATH saved (machine | user) for this test: ' + ps(look + '$s'))
  globalThis.ALIAS = true
}
