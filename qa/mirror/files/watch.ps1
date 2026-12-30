# watch.ps1 <pid of main> <limit before .wslconfig exists, s> <limit with .wslconfig, s>: a process of its own. Takes .wslconfig away when the other distro runs, when time is up, or when main is gone
param([int]$main,[int]$pre,[int]$with); $logName='watch.log'; . "$PSScriptRoot\common.ps1"
$t0=Get-Date; $tc=$null; $born=(Get-Process -Id $main).StartTime; Set-Content "$root\watch.up" 'up'; Say "watching $main, limits $pre s and $with s"; $why=$null; $bad=0
while(-not $why){
  if([IO.File]::Exists("$root\main.done")){ Say 'main ended by itself'; break }
  if(-not $tc -and [IO.File]::Exists($cfg)){ $tc=Get-Date; Say '.wslconfig is there, the short limit counts from now' }
  try{ if((Running) -contains $theirs){ $why='THE OTHER DISTRO RUNS' }; $bad=0 }catch{ $bad++; if($bad -ge 5){ $why='LIST UNREADABLE' } }
  if($tc){ if(((Get-Date)-$tc).TotalSeconds -gt $with){ $why='TIME IS UP' } }elseif(((Get-Date)-$t0).TotalSeconds -gt $pre){ $why='TIME IS UP before .wslconfig' }
  $p=Get-Process -Id $main -ErrorAction SilentlyContinue; if((-not $p -or $p.StartTime -ne $born) -and -not [IO.File]::Exists("$root\main.done")){ $why='MAIN IS GONE' }
  if(-not $why){ Start-Sleep -Milliseconds 700 }
}
if($why){ Set-Content "$root\stop" $why; Say "STOP $why; config: $(DropCfg)"; EndOurs; Say 'own distro ended'
  for($i=0;$i -lt 60 -and (Get-Process -Id $main -ErrorAction SilentlyContinue) -and -not [IO.File]::Exists("$root\main.done");$i++){ Start-Sleep 1 }
  if(OursThere){ $ErrorActionPreference='Continue'; & wsl.exe --unregister $D 2>&1 | Out-Null; Say "own distro removed: $(-not (OursThere))" } }
Say "config at the end: $(DropCfg)"; try{ Say (State) }catch{ Say "state: $_" }; Remove-Item "$root\watch.up" -ErrorAction SilentlyContinue; Say 'END'
