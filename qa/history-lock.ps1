# after the Orca named in the restart marker has ended, holds a file open in the pane's old history folder (read sharing), as a virus scanner does
param([string]$Data, [string]$Name, [string]$Log, [int]$Seconds = 120, [string]$Share = 'Read')
function Put($x) { Add-Content -LiteralPath $Log -Value ((Get-Date).ToUniversalTime().ToString('HH:mm:ss.fff') + ' ' + $x) }
$marker = Join-Path $Data 'orca-runtime-restarting.json'; $end = (Get-Date).AddSeconds(240)
$files = @(Get-ChildItem -LiteralPath $Data -Recurse -File -Filter 'output.log' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match 'terminal-history' -and $_.FullName -match $Name })
Put "LOCK ready, files: $($files.FullName -join ' | ')"
$old = 0
while (!$old -and (Get-Date) -lt $end) { try { $old = [int](([IO.File]::ReadAllText($marker) | ConvertFrom-Json).pid) } catch { Start-Sleep -Milliseconds 15 } }
Put "LOCK old Orca is $old"
while ((Get-Process -Id $old -ErrorAction SilentlyContinue) -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 10 }
Put 'LOCK old Orca has ended'
$held = @(); $until = (Get-Date).AddSeconds(5)
foreach ($f in $files) { while ((Get-Date) -lt $until) { try { $held += [IO.File]::Open($f.FullName, 'Open', 'Read', $Share); Put "LOCK holds ($Share) $($f.FullName)"; break } catch { $why = $_.Exception.Message; Start-Sleep -Milliseconds 20 } } }
if (!$held.Count) { Put "LOCK holds NOTHING: $why" }
Start-Sleep -Seconds $Seconds
$held | ForEach-Object { $_.Dispose() }; Put "LOCK let go of $($held.Count)"
