@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0.." || exit /b 1
title Orca Team - local development
set "ELECTRON_RUN_AS_NODE="
node -e "const v=process.versions.node.split('.');process.exit(process.arch==='x64' && v[0]==='24' && Number(v[1])>=16 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo Install Node.js x64 24.16 or newer in the 24.x series, then try again.
  goto failed
)
set "TOOLS=.tmp\team-pnpm-12.18.0"
if exist "%TOOLS%\node_modules\pnpm\pnpm.exe" goto launch
echo Installing pnpm 12.18.0 for this checkout only...
call npm.cmd install --prefix "%TOOLS%" --no-save --no-package-lock --no-audit --no-fund pnpm@12.18.0
if errorlevel 1 goto failed
if not exist "%TOOLS%\node_modules\pnpm\pnpm.exe" (
  echo pnpm.exe was not installed. Check npm optional dependencies and install script permissions.
  goto failed
)
:launch
node cloud\apps\team\scripts\windows-launch.mjs
if errorlevel 1 goto failed
popd
exit /b 0

:failed
echo Orca Team did not finish normally. See the error above.
popd
pause
exit /b 1
