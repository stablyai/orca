; Handles --delete-app-data instead of electron-builder. The data folders hold junctions to the user's own
; folders (~/.claude\projects, ~/.codex\skills), and the template's RMDir /r deletes the files behind them.
; `rd` removes only the link, and one it cannot remove stays, so nothing behind a link is ever touched.

!include "WordFunc.nsh"

!ifdef DELETE_APP_DATA_ON_UNINSTALL
  !error "deleteAppDataOnUninstall deletes with RMDir /r, which follows links. Use ORCA_DELETE_APP_DATA."
!endif

!macro ORCA_DELETE_APP_DATA_FOLDER NAME
  !if "${NAME}" == ""
    !error "An empty folder name would delete all of the user's app data."
  !endif
  nsExec::Exec '"$SYSDIR\cmd.exe" /d /v:off /c rd /s /q "%ORCA_UNINSTALL_APPDATA%\${NAME}"'
  Pop $1
!macroend

!macro ORCA_DELETE_APP_DATA
  Push $0
  Push $1
  Push $2
  ClearErrors
  ${GetParameters} $0
  ${GetOptions} $0 "--delete-app-data" $0
  ${ifNot} ${Errors}
    ; The template reads the flag from $CMDLINE after this hook; without it, it skips its own delete.
    ${WordReplace} "$CMDLINE" "--delete-app-data" "" "+" $CMDLINE
    ; Electron always uses per-user app data.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}
    ; Passed by variable: cmd would expand a % or ! in the path itself and delete another folder.
    StrCpy $0 $APPDATA
    System::Call 'kernel32::SetEnvironmentVariableW(w "ORCA_UNINSTALL_APPDATA", w r0)'
    ; Only below a full path (C:\x or \\server): with an empty one, rd would delete \Orca on the current drive.
    ReadEnvStr $1 "ORCA_UNINSTALL_APPDATA"
    StrCpy $2 $0 "" 3
    ${if} $1 != $0
    ${orIf} $2 == ""
      StrCpy $0 ""
    ${endIf}
    StrCpy $1 $0 2 1
    StrCpy $2 $0 2
    ${if} $1 == ":\"
    ${orIf} $2 == "\\"
      ; Where a policy turns cmd off, it can wait for a key. Then the data stays and the uninstall goes on.
      nsExec::Exec /TIMEOUT=15000 '"$SYSDIR\cmd.exe" /d /c exit 0'
      Pop $1
      ${if} $1 == "0"
        !insertmacro ORCA_DELETE_APP_DATA_FOLDER "${APP_FILENAME}"
        !ifdef APP_PRODUCT_FILENAME
          !insertmacro ORCA_DELETE_APP_DATA_FOLDER "${APP_PRODUCT_FILENAME}"
        !endif
        !ifdef APP_PACKAGE_NAME
          !insertmacro ORCA_DELETE_APP_DATA_FOLDER "${APP_PACKAGE_NAME}"
        !endif
      ${endIf}
    ${endIf}
    System::Call 'kernel32::SetEnvironmentVariableW(w "ORCA_UNINSTALL_APPDATA", p 0)'
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
  ${endIf}
  ClearErrors
  Pop $2
  Pop $1
  Pop $0
!macroend
