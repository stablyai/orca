; Handles --delete-app-data instead of electron-builder. The data folders hold junctions to the user's own
; folders (~/.claude\projects, ~/.codex\skills), and the template's RMDir /r deletes the files behind them.
; `rd` removes only the link, and one it cannot remove stays, so nothing behind a link is ever touched.

!include "WordFunc.nsh"

!ifdef DELETE_APP_DATA_ON_UNINSTALL
  !error "deleteAppDataOnUninstall deletes with RMDir /r, which follows links. Use ORCA_DELETE_APP_DATA."
!endif

!macro ORCA_DELETE_APP_DATA
  Push $0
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
    nsExec::Exec '"$SYSDIR\cmd.exe" /d /v:off /c rd /s /q "%ORCA_UNINSTALL_APPDATA%\${APP_FILENAME}"'
    Pop $0
    !ifdef APP_PRODUCT_FILENAME
      nsExec::Exec '"$SYSDIR\cmd.exe" /d /v:off /c rd /s /q "%ORCA_UNINSTALL_APPDATA%\${APP_PRODUCT_FILENAME}"'
      Pop $0
    !endif
    !ifdef APP_PACKAGE_NAME
      nsExec::Exec '"$SYSDIR\cmd.exe" /d /v:off /c rd /s /q "%ORCA_UNINSTALL_APPDATA%\${APP_PACKAGE_NAME}"'
      Pop $0
    !endif
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
  ${endIf}
  ClearErrors
  Pop $0
!macroend
