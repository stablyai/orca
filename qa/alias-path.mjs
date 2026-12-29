// The Store alias of wsl.exe first on the search path. Orca puts folders of the saved path back in their saved order,
// so the saved machine path must name the alias folder first. Only on a throwaway GitHub runner.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { lstatSync } from 'node:fs'
import { log } from './lib.mjs'
/** registers the WSL package for this user, as every PC with WSL from the Store has it; `first` also puts its folder first in the saved machine path */
export function aliasFirst(first = true) {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw new Error('SETUP: not a GitHub-hosted runner')
  const dir = join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps')
  // the file appears only once Windows has registered the WSL package for this user, which a fresh runner does late or never
  const there = () => { try { lstatSync(join(dir, 'wsl.exe')); return true } catch { return false } }
  const had = there(); log(`ALIAS PATH the alias file is there by itself: ${had}`)
  const look = `$f={param($v)$i=0;(@($v -split ';'|?{$_}|%{$i++;$d=[Environment]::ExpandEnvironmentVariables($_);if($d -match '\\\\WindowsApps\\\\?$'){"#$i WindowsApps"}elseif($d -match '\\\\System32\\\\?$'){"#$i System32"}}) -join ', ')+" of $i"};$s=(& $f ([Environment]::GetEnvironmentVariable('Path','Machine')))+' | '+(& $f ([Environment]::GetEnvironmentVariable('Path','User')));`
  const ps = (code) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';" + code, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 180000, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PSModulePath$/i.test(k))) }).trim()
  log(`ALIAS PATH saved (machine | user) as the runner has it: ` + ps(look + '$s'))
  log('ALIAS PATH how the saved paths write the alias folder: ' + ps(`$o=foreach($r in 'LocalMachine','CurrentUser'){$n=if($r -eq 'LocalMachine'){'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'}else{'Environment'};$k=[Microsoft.Win32.Registry]::$r.OpenSubKey($n);"$r "+((@(([string]$k.GetValue('Path','','DoNotExpandEnvironmentNames')) -split ';'|?{$_ -match 'WindowsApps'}) -join ' , ') -replace [regex]::Escape($env:USERPROFILE),'<spelled out>')};$o -join ' | '`))
  if (first) {
    ps(`$k=[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment',$true);$v=$k.GetValue('Path','','DoNotExpandEnvironmentNames');$k.SetValue('Path','${dir};'+$v,'ExpandString');$k.Close()`)
    log('ALIAS PATH saved (machine | user) for this test: ' + ps(look + '$s'))
  }
  if (!had) { try { log('ALIAS PATH registered for this user: ' + ps(`$p=@(Get-AppxPackage -AllUsers *WindowsSubsystemForLinux*)[0];if(!$p){'NO PACKAGE'}else{Add-AppxPackage -DisableDevelopmentMode -ForceApplicationShutdown -Register (Join-Path $p.InstallLocation 'AppxManifest.xml');"$($p.Name) $($p.Version)"}`)) } catch (e) { log('ALIAS PATH registering failed: ' + String(e.stderr || e).replace(/\s+/g, ' ').slice(0, 700)) }
    for (let i = 0; i < 30 && !there(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000) }
  log('ALIAS PATH the alias file is there now: ' + there()); if (!there()) { log('VERDICT NO RESULT SETUP: this runner has no Store alias of wsl.exe'); process.exit(0) }
  globalThis.ALIAS = first
}
