# merges newer main into src-pr when <folder>/merge holds "<merge base> <expected tree>"; the PR's and main's shas are those of the job
param([string]$folder)
$f="qa/$folder/merge"; if(-not (Test-Path $f)){ 'no merge'; exit 0 }
$base,$want=(Get-Content $f -Raw).Trim().Split(' '); $main=(Get-Content "qa/$folder/main" -Raw).Trim(); $pr=(Get-Content "qa/$folder/pr" -Raw).Trim()
git -C src-pr fetch -q --depth 1 --filter=blob:none origin $base $main; if($LASTEXITCODE){ throw 'fetch' }
$tree=(git -C src-pr merge-tree --write-tree --merge-base=$base $main $pr | Select-Object -First 1); if($LASTEXITCODE){ throw 'merge conflict' }
if($tree -ne $want){ throw "tree $tree, not $want" }
git -C src-pr read-tree -m -u $tree; if($LASTEXITCODE){ throw 'read-tree' }
$l="PR $pr with main $main merged in, tree $(git -C src-pr write-tree)"; $l; New-Item -ItemType Directory -Force $env:QA_OUT | Out-Null; Add-Content "$env:QA_OUT\log.txt" $l; exit 0
