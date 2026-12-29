$ErrorActionPreference='Stop'; $env:WSL_UTF8='1'; $t="$env:RUNNER_TEMP\alp"; New-Item -ItemType Directory -Force $t | Out-Null
curl.exe -fsSL --retry 3 -o "$t\a.tar.gz" https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/x86_64/alpine-minirootfs-3.25.1-x86_64.tar.gz; if($LASTEXITCODE){ throw 'alpine' }
if((Get-FileHash "$t\a.tar.gz" -Algorithm SHA256).Hash -ne 'b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53'){ throw 'bad hash alpine' }
wsl --import qaalp "$t\d" "$t\a.tar.gz" --version 2; if($LASTEXITCODE){ throw 'import' }
wsl -d qaalp -u root --exec sh -c 'apk add --no-cache git bash 2>&1 | tail -2; adduser -D -u 1000 u; printf "[user]\ndefault=u\n[boot]\nsystemd=false\n" > /etc/wsl.conf; ls -l /bin/stat /bin/sh /usr/bin/readlink /usr/bin/xargs; apk info 2>/dev/null | grep -E "coreutils|findutils" || echo "BusyBox tools only"'; if($LASTEXITCODE){ throw 'alpine setup' }
wsl --terminate qaalp; Start-Sleep 9; "alpine default user: $(wsl -d qaalp --exec id)"; $ErrorActionPreference='Continue'; $env:QA_NO_SELF='1'
foreach($d in 'qaalp','qarun'){ $env:QA_DISTRO=$d; if($d -eq 'qarun'){ $env:QA_ONLY='^[46] ' }; node qa/rewind/run.mjs pr "$pwd\out-pr\lib.cjs" dlinks }
$env:QA_DISTRO='qaalp'; $env:QA_ONLY='^[1-4] |^5 .*(folder in the repo|nothing)'; node qa/rewind/run.mjs main "$pwd\out-main\lib.cjs" dlinks
exit 0
