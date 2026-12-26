param([int]$k)
# 2 minutes of live output; the last step ends a round that is still going after 20 minutes
$o="$env:GITHUB_WORKSPACE\qa-out\r1"; $at="$env:RUNNER_TEMP\watch-at.json"; $end=(Get-Date).AddMinutes(2)
$seen=@{'load.txt'=0;'console.txt'=0;'console-err.txt'=0;'load-err.txt'=0}; if(Test-Path $at){ $seen=Get-Content $at -Raw | ConvertFrom-Json -AsHashtable }
function Show { foreach($n in @($seen.Keys)){ $l=@(Get-Content "$o\$n" -ErrorAction SilentlyContinue); for($i=[int]$seen[$n];$i -lt $l.Count;$i++){ $x=[string]$l[$i]; Write-Host $x.Substring(0,[math]::Min(1500,$x.Length)) }; $seen[$n]=$l.Count } }
$id=[int](Get-Content "$o\pid.txt"); $alive=$true
while((Get-Date) -lt $end -and $alive){ Show; $alive=[bool](Get-Process -Id $id -ErrorAction SilentlyContinue); if($alive){ Start-Sleep 5 } }
if($k -eq 10 -and $alive){ "ROUND STOPPED after 20 minutes"; Stop-Process -Id $id -Force; $alive=$false }
Start-Sleep 1; Show; $seen | ConvertTo-Json | Set-Content $at
if(-not $alive){ 'node has ended'; Add-Content $env:GITHUB_OUTPUT 'done=true' }
exit 0
