; Replaces electron-builder's running-app check, which the installer and the uninstaller both run
; before touching a file. With our capability probe it started Windows PowerShell up to six times
; (about 1-1.5 s each) and missed exactly one leftover process (electron-builder #10454: .Count on
; one CimInstance is empty in PowerShell 5.1), so the old uninstaller then failed on busy files and
; a silent update exited with code 2. This walks the process list in-process and stops every
; process whose image is under $INSTDIR\. The terminal daemon normally runs from a relocated copy
; outside $INSTDIR, so terminals survive; never fall back to matching Orca.exe by name, which would
; also stop that copy. A daemon that could not be relocated runs from $INSTDIR and is stopped like
; any other process: it holds the files being replaced, so sparing it would fail the update.
; An update gives the quitting app ORCA_UPDATE_EXIT_GRACE_MS to exit on its own (Orca's exit
; watchdog fires first: WINDOWS_UPDATE_INSTALL_EXIT_TIMEOUT_MS, update-install-exit-watchdog.ts;
; older releases allowed themselves 20 s, so the grace outlasts that too);
; a manual install asks first, then stops it at once. What still runs 2 s after that gets "cannot
; be closed", whose silent default quits before any file has been changed. A silent install first
; keeps scanning for up to about 20 s more without stopping anything: a CLI call started during the
; restart exits on its own, and an app the user opened meanwhile is theirs. If still blocked it
; names the process in %LOCALAPPDATA%\Orca\update-blocked.txt and, when the updater asked for a
; relaunch (--force-run), reopens the app without elevation before quitting.
; A process this non-elevated installer cannot open (UAC-elevated, or another user's) is skipped,
; as the stock check skipped one whose path it could not read; the uninstaller's rollback still
; guards the files it holds. Before scanning, the installer writes %LOCALAPPDATA%\Orca\install.lock
; with its PID (removed in customInstall or on Quit) so a paired SSH orcad running an elevated
; Session 0 browser sidecar stops it and holds restart until the install completes. While the scan
; finds no openable process in $INSTDIR, a sharing-violation probe on Orca.exe waits out the
; initial grace window for an invisible sidecar to finish exiting without prompting or terminating.
!define ORCA_UPDATE_EXIT_GRACE_MS 22000
; Extra scans a silent install makes, without terminating anything, before it gives up.
!define ORCA_SILENT_BLOCKED_SCANS 10
!define ORCA_SILENT_BLOCKED_SCAN_INTERVAL_MS 2000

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

; Name what blocked a silent install, for the next launch to report: a process from the install folder,
; or a file that cannot be moved and, if known, the program using it. Only called at the final give-up:
; a marker from a successful update would wrongly report a block forever. UTF-16LE keeps non-ASCII paths
; intact.
!macro ORCA_WRITE_UPDATE_BLOCKED_MARKER PID_REG IMAGE_REG FILE
  Push $R4
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  CreateDirectory "$LOCALAPPDATA\Orca"
  ClearErrors
  ; w truncates any stale marker from an earlier blocked attempt.
  FileOpen $R4 "$LOCALAPPDATA\Orca\update-blocked.txt" w
  ${IfNot} ${Errors}
    FileWriteUTF16LE /BOM $R4 "pid=${PID_REG}$\r$\nimage=${IMAGE_REG}$\r$\nfile=${FILE}$\r$\n"
    FileClose $R4
  ${EndIf}
  ClearErrors
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
  Pop $R4
!macroend

; Ends a blocked silent install, while the old version still has all its files.
!macro ORCA_QUIT_BLOCKED_SILENT_INSTALL PID_REG IMAGE_REG FILE
  ${If} "${IMAGE_REG}${FILE}" != ""
    !insertmacro ORCA_WRITE_UPDATE_BLOCKED_MARKER ${PID_REG} ${IMAGE_REG} "${FILE}"
  ${EndIf}
  !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
  ; Relaunch only when a successful install would, unelevated even from a per-machine installer.
  ${If} ${isForceRun}
    ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" ""
  ${EndIf}
  Quit
!macroend

!macro customCheckAppRunning
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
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
  !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $6
  ; $R8 is the tick count after which processes still running are terminated.
  System::Call "kernel32::GetTickCount() i .R8"
  !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $5
  IntOp $R8 $R8 + ${ORCA_UPDATE_EXIT_GRACE_MS}
  StrCpy $0 ""
  ; $2 is the tick count of the first pass that terminated something.
  StrCpy $2 ""
  ; $9 counts read-only rescans; ${isUpdated} below overwrites $R9.
  StrCpy $9 0

  ${Do}
    ; $3 is this pass's start; $1 is how far past the grace deadline it is.
    System::Call "kernel32::GetTickCount() i .r3"
    IntOp $1 $3 - $R8
    ; $R7 counts processes still running from $INSTDIR on this pass.
    StrCpy $R7 0
    ; $7/$8 keep this pass's first install-folder process for the give-up marker.
    StrCpy $7 ""
    StrCpy $8 ""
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
              ; $R4 is free here: compare a copy so $R5 keeps the full path for the marker.
              StrLen $R6 "$INSTDIR\"
              StrCpy $R4 $R5 $R6
              ${If} $R4 == "$INSTDIR\"
                IntOp $R7 $R7 + 1
                ${If} $7 == ""
                  StrCpy $7 $R3
                  StrCpy $8 $R5
                ${EndIf}
                ; $0 is set only after a pass that found something (and, on a manual install,
                ; after the user agreed), so nothing is terminated before that.
                ${If} $1 >= 0
                ${AndIf} $0 != ""
                ${AndIf} $9 == 0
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

    ; Only a scan that ran and found nothing ends the check; a failed snapshot is retried.
    ${If} $R7 == 0
    ${AndIf} $R0 <> -1
      IntOp $4 $3 - $5
      ${If} $4 < 0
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
          ${ExitDo}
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
      ; Check how long the process list has stayed busy since the first close attempt.
      IntOp $4 $3 - $2
      ${If} $4 >= 2000
!ifndef BUILD_UNINSTALLER
        ${If} ${Silent}
          IntOp $9 $9 + 1
          ${If} $9 <= ${ORCA_SILENT_BLOCKED_SCANS}
            Sleep ${ORCA_SILENT_BLOCKED_SCAN_INTERVAL_MS}
            ${Continue}
          ${EndIf}
          !insertmacro ORCA_QUIT_BLOCKED_SILENT_INSTALL $7 $8 ""
        ${EndIf}
        ; This pass counted processes before asking them to exit. Recheck once before prompting.
        ${If} $9 == 0
        ${AndIf} $R7 != 0
          StrCpy $9 1
          Sleep 100
          ${Continue}
        ${EndIf}
!endif
        ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          Quit
        ${EndIf}
        System::Call "kernel32::GetTickCount() i .R8"
        !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $6
        !insertmacro ORCA_SET_BUSY_FILE_GRACE $R8 $5
        StrCpy $2 ""
        StrCpy $9 0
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
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!ifndef BUILD_UNINSTALLER
  ; Redefines electron-builder's uninstallOldVersion macro, which is inserted next. NSIS allows that from
  ; inside a macro only if the other one was defined later, as here.
  !include "${ORCA_OLD_VERSION_REMOVAL}"
!endif
!macroend
