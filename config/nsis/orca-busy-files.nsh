; Names the file and the program that keep the old version from being removed. The running-app check only sees
; programs that run from the install folder, but any program can have a file in it open, for example a virus
; scanner. The old uninstaller then failed, and setup said "cannot be closed" while Orca was not running (#92573).

; Opens $R6 with full sharing and closes it. $R7: 0, or why Windows refused.
!macro ORCA_TRY_FILE ACCESS
  System::Call "kernel32::CreateFileW(w R6, i ${ACCESS}, i 7, p 0, i 3, i 0x2200000, p 0) p .R8 ?e"
  Pop $R7
  ${if} $R8 <> -1
    System::Call "kernel32::CloseHandle(p R8)"
    StrCpy $R7 0
  ${endIf}
!macroend

; Inserted by customHeader: the functions need names that electron-builder defines after our hooks.
!macro ORCA_BUSY_FILE_FUNCTIONS
  ; Replaces the folder in $R6 with the first file in it that refuses the access in $R9, or "".
  Function orcaFindBusyFile
    Push $0
    Push $1
    Push $2
    StrCpy $2 $R6
    StrCpy $R6 ""
    FindFirst $0 $1 "$2\*.*"
    ${Do}
      ${if} $1 == ""
        ${ExitDo}
      ${endIf}
      ${if} $1 != "."
      ${andIf} $1 != ".."
        StrCpy $R6 "$2\$1"
        ${if} ${FileExists} "$R6\*.*"
          Call orcaFindBusyFile
        ${else}
          !insertmacro ORCA_TRY_FILE R9
          ${if} $R7 = 0
            StrCpy $R6 ""
          ${endIf}
        ${endIf}
        ${if} $R6 != ""
          ${ExitDo}
        ${endIf}
      ${endIf}
      FindNext $0 $1
    ${Loop}
    FindClose $0
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Sets $R8 to the process ID and $R9 to the name of a program that uses the file $R6, or both to "".
  Function orcaFindFileUser
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    StrCpy $R8 ""
    StrCpy $R9 ""
    System::Call "rstrtmgr::RmStartSession(*i .r0, i 0, w .r1) i .r2"
    ${if} $2 = 0
      ; The file's name, and an array of that one name.
      System::Call "*(&w${NSIS_MAX_STRLEN} R6) p .r1"
      System::Call "*(p r1) p .r2"
      System::Call "rstrtmgr::RmRegisterResources(i r0, i 1, p r2, i 0, p 0, i 0, p 0)"
      System::Free $2
      System::Free $1
      ; Room for 50 RM_PROCESS_INFO of 668 bytes: process ID, start time, WCHAR name[256], ...
      System::Alloc 33400
      Pop $1
      System::Call "rstrtmgr::RmGetList(i r0, *i .r2, *i 50 r3, p r1, *i .r4) i .r4"
      ${if} $4 = 0
      ${andIf} $3 > 0
        System::Call "*$1(i .R8, i, i, &w256 .R9)"
      ${endIf}
      System::Free $1
      System::Call "rstrtmgr::RmEndSession(i r0)"
    ${endIf}
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

  ; Returns once no file keeps the old version in $R2 from being removed. After 15 s it asks the user, or ends
  ; a silent install; the old version still has all its files then. $R0 is the old uninstaller's last exit code:
  ; looking at every file takes seconds, so that is left until it has failed.
  Function orcaWaitForBusyFiles
    Push $0
    Push $1
    System::Call "kernel32::GetTickCount() i .R5"
    ${Do}
      StrCpy $R6 ""
      ; DELETE, which a move asks for.
      StrCpy $R9 0x10000
      StrCpy $0 $R2 2
      StrCpy $1 $PLUGINSDIR 2
      ${if} $0 != $1
        ; To a TEMP on another drive, a move is a copy, which needs FILE_READ_DATA too.
        StrCpy $R9 0x10001
        ; It also leaves a loaded program file behind and still reports success, so the new version started with
        ; an old Orca.exe (#13924). When Orca moves to another folder, the old one may still be running: its
        ; uninstaller ends it, and nothing can mix.
        ${if} $R2 == $INSTDIR
          StrCpy $R6 "$R2\${APP_EXECUTABLE_FILENAME}"
          ; DELETE | FILE_WRITE_DATA: refused with ERROR_SHARING_VIOLATION (32) while it is loaded.
          !insertmacro ORCA_TRY_FILE 0x10002
          ${if} $R7 <> 32
            StrCpy $R6 ""
          ${endIf}
        ${endIf}
      ${endIf}
      ${if} $R6 == ""
      ${andIf} $R0 != 0
        StrCpy $R6 $R2
        Call orcaFindBusyFile
      ${endIf}
      ${if} $R6 == ""
        ${ExitDo}
      ${endIf}
      System::Call "kernel32::GetTickCount() i .r0"
      IntOp $0 $0 - $R5
      ${if} $0 >= 15000
        Call orcaFindFileUser
        ${if} ${Silent}
          ; Without the install folder, which can hold the user's name.
          StrLen $0 "$R2\"
          StrCpy $0 $R6 "" $0
          !insertmacro ORCA_QUIT_BLOCKED_SILENT_INSTALL $R8 $R9 $0
        ${endIf}
        ${if} $R9 != ""
          StrCpy $R9 "Program: $R9 (process $R8)$\r$\n"
        ${endIf}
        ; Windows' own text for the error, in the user's language.
        System::Call "kernel32::FormatMessageW(i 0x1200, p 0, i R7, i 0, w .r0, i ${NSIS_MAX_STRLEN}, p 0)"
        ${if} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${PRODUCT_NAME} cannot be updated yet, because Windows cannot move this file:$\r$\n$\r$\n$R6$\r$\n$\r$\n$0$R9$\r$\nClick Retry to try again, or Cancel to keep the installed version." IDCANCEL`
          !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
          Quit
        ${endIf}
        ; Refresh the lock's date, in case the message sat open past the hold cap.
        System::Call "kernel32::GetCurrentProcessId() i .r0"
        !insertmacro ORCA_ACQUIRE_OWNED_INSTALL_LOCK $0
      ${endIf}
      Sleep 1000
    ${Loop}
    Pop $1
    Pop $0
  FunctionEnd
!macroend
