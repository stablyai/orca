; Replaces electron-builder's running-app check, which the installer and the uninstaller both run
; before touching a file. With our capability probe it started Windows PowerShell up to six times
; (about 1-1.5 s each) and missed exactly one leftover process (electron-builder #10454: .Count on
; one CimInstance is empty in PowerShell 5.1), so the old uninstaller then failed on busy files and
; a silent update exited with code 2. This walks the process list in-process and stops every
; process whose image is under $INSTDIR\. The terminal daemon normally runs from a relocated copy
; outside $INSTDIR, so terminals survive; never fall back to matching Orca.exe by name, which would
; also stop that copy. A daemon that could not be relocated runs from $INSTDIR and is stopped like
; any other process: it holds the files being replaced, so sparing it would fail the update.
; An external /S --updated upgrade waits without an install.lock, then returns 1618 if still busy.
; Only an admitted native handoff (--orca-update-handoff, or legacy --force-run) may stop processes.
; An admitted update gives the quitting app ORCA_UPDATE_EXIT_GRACE_MS to exit on its own (Orca's exit
; watchdog fires first: WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS, update-install-exit-watchdog.ts;
; older releases allowed themselves 20 s, so the grace outlasts that too);
; a manual install asks first, then stops it at once. What still runs 2 s after that gets "cannot
; be closed", whose silent default quits before any file has been changed.
; A process this non-elevated installer cannot open (UAC-elevated, or another user's) is skipped,
; as the stock check skipped one whose path it could not read; the uninstaller's rollback still
; guards the files it holds. Before an admitted scan, the installer writes %LOCALAPPDATA%\Orca\install.lock
; with its PID (removed in customInstall or on Quit) so a paired SSH orcad running an elevated
; Session 0 browser sidecar stops it and holds restart until the install completes. While the scan
; finds no openable process in $INSTDIR, a sharing-violation probe on Orca.exe waits out the
; initial grace window for an invisible sidecar to finish exiting without prompting or terminating.
!define ORCA_UPDATE_EXIT_GRACE_MS 22000
!define ORCA_UPDATE_BUSY_EXIT_CODE 1618 ; ERROR_INSTALL_ALREADY_RUNNING: retry after Orca closes.
Var /GLOBAL orcaSilentUpdateProbe

!macro ORCA_DEFER_BUSY_UPDATE
  DetailPrint "Orca is running; close Orca and retry the update (1618)."
  SetErrorLevel ${ORCA_UPDATE_BUSY_EXIT_CODE}
  Quit
!macroend

; PROCESSENTRY32W below is laid out for the 32-bit installer electron-builder builds.
!if ${NSIS_PTR_SIZE} != 4
  !error "orca-process-check.nsh assumes a 32-bit NSIS (PROCESSENTRY32W is 556 bytes)"
!endif

; Sync %LOCALAPPDATA%\Orca\install.lock with windowsInstallLockPath() in
; src/shared/remote-runtime/serve-supervisor/serve-bundle-coordination.ts.
!macro ORCA_WRITE_INSTALL_LOCK PID_REG
  Push $R4
  Push $R5
  Push $R6
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  CreateDirectory "$LOCALAPPDATA\Orca"
  StrCpy $R5 "$LOCALAPPDATA\Orca\install.lock.${PID_REG}.tmp"
  StrCpy $R6 "$LOCALAPPDATA\Orca\install.lock"
  ClearErrors
  FileOpen $R4 "$R5" w
  ${IfNot} ${Errors}
    FileWrite $R4 "${PID_REG}"
    FileClose $R4
    ; MOVEFILE_REPLACE_EXISTING (1): atomically replaces any stale lock from a crashed run.
    System::Call "kernel32::MoveFileExW(w R5, w R6, i 1) i .R4"
    ${If} $R4 == 0
      Sleep 50
      System::Call "kernel32::MoveFileExW(w R5, w R6, i 1) i .R4"
      ${If} $R4 == 0
        Delete "$R5"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
  Pop $R6
  Pop $R5
  Pop $R4
!macroend

!macro ORCA_REMOVE_INSTALL_LOCK
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  Delete "$LOCALAPPDATA\Orca\install.lock"
  ClearErrors
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
!macroend

; During an update, uninstallOldVersion runs this uninstaller while the outer installer still owns
; install.lock; never overwrite or delete the outer installer's lock.
; Preserve $R9: electron-builder's ${isUpdated} overwrites $R9 with "true"/"false".
!macro ORCA_ACQUIRE_OWNED_INSTALL_LOCK PID_REG
  !ifdef BUILD_UNINSTALLER
    Push $R9
    ${IfNot} ${isUpdated}
      !insertmacro ORCA_WRITE_INSTALL_LOCK ${PID_REG}
    ${EndIf}
    Pop $R9
  !else
    !insertmacro ORCA_WRITE_INSTALL_LOCK ${PID_REG}
  !endif
!macroend

!macro ORCA_RELEASE_OWNED_INSTALL_LOCK
  !ifdef BUILD_UNINSTALLER
    Push $R9
    ${IfNot} ${isUpdated}
      !insertmacro ORCA_REMOVE_INSTALL_LOCK
    ${EndIf}
    Pop $R9
  !else
    !insertmacro ORCA_REMOVE_INSTALL_LOCK
  !endif
!macroend

; Set GRACE_REG to NOW_REG + grace when we own install.lock, or NOW_REG during uninstallOldVersion retries
; so a stuck holder does not repeat the 22 s busy-file wait across all five retries.
!macro ORCA_SET_BUSY_FILE_GRACE NOW_REG GRACE_REG
  !ifdef BUILD_UNINSTALLER
    Push $R9
    ${If} ${isUpdated}
      StrCpy ${GRACE_REG} ${NOW_REG}
    ${Else}
      IntOp ${GRACE_REG} ${NOW_REG} + ${ORCA_UPDATE_EXIT_GRACE_MS}
    ${EndIf}
    Pop $R9
  !else
    IntOp ${GRACE_REG} ${NOW_REG} + ${ORCA_UPDATE_EXIT_GRACE_MS}
  !endif
!macroend

!macro customCheckAppRunning
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  ; Keep our PID in $6, not $R9: ${isUpdated} overwrites $R9 with "true"/"false".
  System::Call "kernel32::GetCurrentProcessId() i .r6"
  StrCpy $orcaSilentUpdateProbe 0
  !ifndef BUILD_UNINSTALLER
    ${If} ${Silent}
    ${AndIf} ${isUpdated}
    ${AndIfNot} ${isForceRun}
      ; --force-run preserves handoffs from older updaters; the explicit marker also covers install-on-quit.
      ${StdUtils.TestParameter} $R0 "orca-update-handoff"
      ${If} $R0 != "true"
        StrCpy $orcaSilentUpdateProbe 1
      ${EndIf}
    ${EndIf}
  !endif
  ; install.lock can stop sidecars, so an unattended probe must not publish it while Orca is busy.
  ${If} $orcaSilentUpdateProbe == 0
    !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $6
  ${EndIf}
  ; $R8 is the tick count after which processes still running are terminated.
  System::Call "kernel32::GetTickCount() i .R8"
  !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $5
  IntOp $R8 $R8 + ${ORCA_UPDATE_EXIT_GRACE_MS}
  StrCpy $0 ""
  ; $2 is the tick count of the first pass that terminated something.
  StrCpy $2 ""

  ${Do}
    ; $3 is this pass's start; $1 is how far past the grace deadline it is.
    System::Call "kernel32::GetTickCount() i .r3"
    IntOp $1 $3 - $R8
    ; $R7 counts processes still running from $INSTDIR on this pass.
    StrCpy $R7 0
    System::Call "kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .R0"
    ; PROCESSENTRY32W: nine 4-byte fields, then WCHAR szExeFile[260].
    System::Alloc 556
    Pop $R1
    ${If} $R1 = 0
      ; Out of memory: count nothing rather than read through a null buffer.
      ${If} $R0 <> -1
        System::Call "kernel32::CloseHandle(p R0)"
      ${EndIf}
      StrCpy $R0 -1
    ${EndIf}
    ${If} $R0 <> -1
      System::Call "*$R1(i 556)"
      System::Call "kernel32::Process32FirstW(p R0, p R1) i .R2"
      ${DoWhile} $R2 != 0
        System::Call "*$R1(i, i, i .R3)"
        ; Skip this process: an uninstaller run in place lives in $INSTDIR.
        ${If} $R3 != $6
          ; PROCESS_QUERY_LIMITED_INFORMATION; fails for a process this installer may not open.
          System::Call "kernel32::OpenProcess(i 0x1000, i 0, i R3) p .R4"
          ${If} $R4 != 0
            System::Call "kernel32::QueryFullProcessImageNameW(p R4, i 0, w .R5, *i ${NSIS_MAX_STRLEN}) i .R6"
            System::Call "kernel32::CloseHandle(p R4)"
            ${If} $R6 != 0
              ; StrCmp is case-insensitive; the separator keeps a sibling like "Orca-old" out.
              StrLen $R6 "$INSTDIR\"
              StrCpy $R5 $R5 $R6
              ${If} $R5 == "$INSTDIR\"
                IntOp $R7 $R7 + 1
                ; $0 is set only after a pass that found something (and, on a manual install,
                ; after the user agreed), so nothing is terminated before that.
                ${If} $1 >= 0
                ${AndIf} $0 != ""
                ${AndIf} $orcaSilentUpdateProbe == 0
                  ${If} $2 == ""
                    StrCpy $2 $3
                  ${EndIf}
                  ; PROCESS_TERMINATE
                  System::Call "kernel32::OpenProcess(i 1, i 0, i R3) p .R4"
                  ${If} $R4 != 0
                    System::Call "kernel32::TerminateProcess(p R4, i 1)"
                    System::Call "kernel32::CloseHandle(p R4)"
                  ${EndIf}
                ${EndIf}
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
        System::Call "kernel32::Process32NextW(p R0, p R1) i .R2"
      ${Loop}
      System::Call "kernel32::CloseHandle(p R0)"
    ${EndIf}
    ${If} $R1 <> 0
      System::Free $R1
    ${EndIf}

    ${If} $orcaSilentUpdateProbe == 1
      ${If} $R7 != 0
      ${OrIf} $R0 == -1
        ${If} $1 >= 0
          !insertmacro ORCA_DEFER_BUSY_UPDATE
        ${EndIf}
        Sleep 100
        ${Continue}
      ${EndIf}
    ${EndIf}

    ; Only a scan that ran and found nothing ends the check; a failed snapshot is retried.
    ${If} $R7 == 0
    ${AndIf} $R0 <> -1
      IntOp $4 $3 - $5
      ${If} $4 < 0
      ${OrIf} $orcaSilentUpdateProbe == 1
        StrCpy $R5 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ; FILE_WRITE_DATA | DELETE (0x10002), no sharing (0), OPEN_EXISTING (3): fails with
        ; ERROR_SHARING_VIOLATION (32) or ERROR_LOCK_VIOLATION (33) while any process executes Orca.exe.
        System::Call "kernel32::CreateFileW(w R5, i 0x10002, i 0, p 0, i 3, i 0x80, p 0) p .R4 ?e"
        Pop $R6
        ${If} $R4 <> -1
          System::Call "kernel32::CloseHandle(p R4)"
          ${ExitDo}
        ${ElseIf} $R6 != 32
        ${AndIf} $R6 != 33
          ${If} $orcaSilentUpdateProbe == 1
          ${AndIf} $R6 != 2
          ${AndIf} $R6 != 3
            !insertmacro ORCA_DEFER_BUSY_UPDATE
          ${EndIf}
          ${ExitDo}
        ${ElseIf} $orcaSilentUpdateProbe == 1
        ${AndIf} $4 >= 0
          !insertmacro ORCA_DEFER_BUSY_UPDATE
        ${EndIf}
      ${Else}
        ${ExitDo}
      ${EndIf}
    ${ElseIf} $0 == ""
      StrCpy $0 "running"
      ${IfNot} ${isUpdated}
        ${If} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDCANCEL`
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          Quit
        ${EndIf}
        System::Call "kernel32::GetTickCount() i .R8"
        ; Refresh lock mtime and busy-file grace in case the prompt sat open past the hold cap.
        !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $6
        !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $5
      ${EndIf}
      DetailPrint "$(appClosing)"
    ${ElseIf} $2 != ""
      ; A fresh scan 2 s after the first termination still finds something: TerminateProcess was
      ; refused or the app keeps starting again.
      IntOp $4 $3 - $2
      ${If} $4 >= 2000
        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          Quit
        ${EndIf}
        System::Call "kernel32::GetTickCount() i .R8"
        !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $6
        !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $5
        StrCpy $2 ""
      ${EndIf}
    ${ElseIf} $R0 = -1
    ${AndIf} $1 >= 2000
      ; The process list cannot be read at all.
      ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
        !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
        Quit
      ${EndIf}
      System::Call "kernel32::GetTickCount() i .R8"
      !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $6
      !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $5
    ${EndIf}

    Sleep 100
  ${Loop}
  ${If} $orcaSilentUpdateProbe == 1
    !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $6
  ${EndIf}
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
