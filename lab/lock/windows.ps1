$ErrorActionPreference='Stop'; $bad=0; $C="$PWD\out"; $lock='V:\slot\.install-lock'
"create vdisk file=`"$PWD\d.vhd`" maximum=64 type=fixed`nselect vdisk file=`"$PWD\d.vhd`"`nattach vdisk`ncreate partition primary`nformat fs=fat32 quick`nassign letter=V" | Set-Content d.txt; diskpart /s d.txt | Out-Null
New-Item -ItemType Directory V:\slot | Out-Null
function Free { (New-Object IO.DriveInfo 'V').AvailableFreeSpace }
# Leaves exactly this many free clusters.
function Fill($clusters) { $u=(Get-CimInstance Win32_Volume -Filter "DriveLetter='V:'").BlockSize; $f=[IO.File]::Create('V:\ballast'); $f.SetLength((Free)-$clusters*$u); $f.Close(); if ((Free) -ne $clusters*$u) { "  VOID: $(Free) bytes free"; $script:bad=1 } }
function Clean { Remove-Item V:\ballast,V:\slot\* -Recurse -Force -ErrorAction SilentlyContinue; Get-ChildItem V:\slot -Force | Remove-Item -Recurse -Force }
function Run($n) { $line=Get-Content "$C\$n" -Raw; cmd.exe /d /c "$line > `"$C\o`" 2> `"$C\e`""; $script:code=$LASTEXITCODE; $script:out="$(Get-Content $C\o -Raw)".Trim(); $script:err="$(Get-Content $C\e -Raw)".Trim() }
function Say($t,$good) { $left=(Get-ChildItem V:\slot -Force | % Name) -join ' '; "$t | exit $code | out=$out | err=$($err -replace '\s+',' ') | left=$left"; if (-not $good) { "  WRONG: $t"; $script:bad=1 } }
function None { @(Get-ChildItem V:\slot -Force).Count -eq 0 }
function Own { Get-Content "$lock\.orca-fence-owner" -Raw -ErrorAction SilentlyContinue }
Clean; Run create; Say 'normal' ($code -eq 0 -and $out -eq 'OK' -and (Own) -eq '3f0c9a1e-1111-4222-8333-444455556666')
Run create; Say 'busy' ($code -eq 0 -and $out -eq 'BUSY')
Clean; Fill 1; Run create; Say 'full, folder fits, owner does not' ($code -eq 78 -and (None) -and $err -match 'space')
Clean; Fill 0; Run create; Say 'full, folder does not fit' ($code -eq 78 -and (None) -and $err -match 'space')
Clean; Run create; Say 'after space is freed' ($out -eq 'OK')
Clean; Run create-bad; Say 'owner cannot be written' ($code -eq 78 -and (None))
function Old { New-Item -ItemType Directory $lock | Out-Null; Set-Content "$lock\.orca-fence-owner" old -NoNewline; (Get-Item $lock -Force).LastWriteTimeUtc=[DateTime]'2000-01-01' }
function Steal { $script:out="$(powershell.exe -NoProfile -ExecutionPolicy Bypass -File $C\steal.ps1 2>$C\e)".Trim(); $script:code=$LASTEXITCODE; $script:err="$(Get-Content $C\e -Raw)".Trim() }
Copy-Item $C\steal $C\steal.ps1
Clean; Old; Steal; Say 'take over' ($out -eq 'OK' -and (Own) -eq '3f0c9a1e-1111-4222-8333-444455556666')
Clean; Old; Fill 1; Steal; Say 'take over, one cluster free' ((Own) -ne '' -or -not (Test-Path $lock)); "owner after: $(Own)"
exit $bad
