# look.ps1: reads only. Says whether main.ps1 may start, and what is there now
$logName=$null; . "$PSScriptRoot\common.ps1"
Say (State); $w=@(Reasons); if($w.Count){ "DO NOT START: $($w -join '; ')" }else{ 'MAY START' }
