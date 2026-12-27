# After the lead's go: builds the gh/glab stand-ins and writes hashes.json from the reviewed list. Starts no app and calls no wsl.
$q='C:\Users\qaowner\q777'; $g="$q\guard2"; New-Item -ItemType Directory -Force "$q\stub-bin","$q\runs" | Out-Null
$want=Get-Content "$g\reviewed.json" -Raw | ConvertFrom-Json; $h=[ordered]@{}
foreach($p in $want.PSObject.Properties){ $now=(Get-FileHash "$g\$($p.Name)" -Algorithm SHA256).Hash.ToLower(); if($now -ne $p.Value){ throw "$($p.Name) is not the reviewed file" }; $h[$p.Name]=$now }
foreach($c in 'gh','glab'){ & C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo "/out:$q\stub-bin\$c.exe" "$g\stub.cs"; $h["$c.exe"]=(Get-FileHash "$q\stub-bin\$c.exe" -Algorithm SHA256).Hash.ToLower() }
[IO.File]::WriteAllText("$g\hashes.json",($h | ConvertTo-Json)); "installed $($h.Count) files"
