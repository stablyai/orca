# After the lead's go: builds the gh/glab stand-ins and writes hashes.json from the reviewed list. Starts no app and calls no wsl.
$g=$PSScriptRoot; $q=Split-Path $g; New-Item -ItemType Directory -Force "$q\stub-bin","$q\runs" | Out-Null
function Hash($f){ $s=[Security.Cryptography.SHA256]::Create(); -join ($s.ComputeHash([IO.File]::ReadAllBytes($f)) | % { $_.ToString('x2') }) }
$want=Get-Content "$g\reviewed.json" -Raw | ConvertFrom-Json; $h=[ordered]@{}
foreach($p in $want.PSObject.Properties){ $now=Hash "$g\$($p.Name)"; if($now -ne $p.Value){ throw "$($p.Name) is not the reviewed file" }; $h[$p.Name]=$now }
foreach($c in 'gh','glab'){ & C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo "/out:$q\stub-bin\$c.exe" "$g\stub.cs"; $h["$c.exe"]=Hash "$q\stub-bin\$c.exe" }
[IO.File]::WriteAllText("$g\hashes.json",($h | ConvertTo-Json)); "installed $($h.Count) files"
