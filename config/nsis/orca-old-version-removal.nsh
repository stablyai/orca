; electron-builder's uninstallOldVersion with one difference: the old version counts as removed once its
; registry entry is gone, which its uninstaller deletes last. electron-builder goes by the exit code, but
; an uninstaller built without orca-command-line-flags.nsh can remove Orca and still exit with a crash
; code. Setup then retried, said "cannot be closed" and stopped, with Orca gone.
; The arguments, the five tries and the message are electron-builder's.

!macroundef uninstallOldVersion
!macro uninstallOldVersion ROOT_KEY
  ReadRegStr $R1 ${ROOT_KEY} "${UNINSTALL_REGISTRY_KEY}" UninstallString
  !insertmacro GetInQuotes $R1 $R1
  ReadRegStr $R2 ${ROOT_KEY} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} ${FileExists} $R1
  ${andIf} $R2 != ""
  ${andIf} $installMode == "CurrentUser"
  ${andIfNot} ${isDeleteAppData}
    StrCpy $R3 ""
    ${if} $keepShortcuts == "true"
      StrCpy $R3 "--keep-shortcuts"
    ${endIf}
    CopyFiles /SILENT $R1 "$PLUGINSDIR\old-uninstaller.exe"
    ; $R4 counts the tries. handleUninstallResult, inserted next, reports a $R0 other than 0.
    StrCpy $R4 0
    ${Do}
      IntOp $R4 $R4 + 1
      ${if} $R4 > 5
      ${andIfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY`
        ${ExitDo}
      ${endIf}
      ClearErrors
      ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S /KEEP_APP_DATA /currentuser $R3 --updated _?=$R2' $R0
      ${if} ${Errors}
        ; Windows would not start the copy; electron-builder's function can also run the original.
        Push "${ROOT_KEY}"
        Call uninstallOldVersion
        ${ExitDo}
      ${endIf}
      ReadRegStr $R5 ${ROOT_KEY} "${UNINSTALL_REGISTRY_KEY}" UninstallString
      ${if} $R5 == ""
        StrCpy $R0 0
      ${endIf}
      ClearErrors
      ${if} $R0 == 0
        ${ExitDo}
      ${endIf}
      Sleep 1000
    ${Loop}
  ${else}
    Push "${ROOT_KEY}"
    Call uninstallOldVersion
  ${endIf}
!macroend
