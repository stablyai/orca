; Assisted installer pages: folder choice on a manual install, unattended on an update.
; electron-builder's own page (allowToChangeInstallationDirectory) accepts any folder whose path
; contains "orca", and updates/uninstalls RMDir /r the install folder. So a folder that holds
; anything other than an Orca install gets an "Orca" subfolder instead.

!ifndef BUILD_UNINSTALLER
  Var /GLOBAL orcaTargetDir
  Var /GLOBAL orcaTargetDirWritable
  Var /GLOBAL orcaTrustedDir
  Var /GLOBAL orcaPreviousInstallDir
!endif

; Per-user only, as before: updates run unelevated. The one-click installer ignored /allusers, and
; the wizard would otherwise act on it before it looks at $isForceCurrentInstall.
!macro customInstallMode
  !define /redef isForAllUsers `"0" == "1"`
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro ORCA_INIT_INSTALL_DIRECTORY
  ; A leftover per-machine registration must not turn a silent update into a UAC prompt.
  ${ifNot} ${UAC_IsInnerInstance}
    StrCpy $hasPerMachineInstallation "0"
    !insertmacro setInstallModePerUser
  ${endIf}
  ReadRegStr $orcaPreviousInstallDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCpy $orcaTrustedDir $orcaPreviousInstallDir
  Push $R0
  !insertmacro GetDParameter $R0
  ${if} $R0 == ""
    ; The registered or default folder: reinstalling over a damaged install must stay in place.
    StrCpy $orcaTrustedDir $INSTDIR
  ${elseIfNot} ${isUpdated}
    StrCpy $orcaTargetDir $INSTDIR
    Call orcaResolveTargetDir
    StrCpy $INSTDIR $orcaTargetDir
    ${if} ${Silent}
      Call orcaProbeTargetDir
      ${if} $orcaTargetDirWritable != "1"
        SetErrorLevel 2
        Quit
      ${endIf}
    ${endIf}
  ${endIf}
  Pop $R0
  ClearErrors
!macroend

!macro ORCA_INSTALL_DIRECTORY_FUNCTIONS
  ; Rewrites $orcaTargetDir to a folder that is safe to delete recursively later.
  Function orcaResolveTargetDir
    Push $0
    Push $1
    ${Do}
      StrCpy $0 $orcaTargetDir 1 -1
      ${if} $0 != "\"
        ${ExitDo}
      ${endIf}
      StrCpy $orcaTargetDir $orcaTargetDir -1
    ${Loop}
    StrLen $0 $orcaTargetDir
    ${if} $0 <= 2
      StrCpy $orcaTargetDir "$orcaTargetDir\${PRODUCT_FILENAME}"
    ${endIf}
    ${Do}
      ${if} $orcaTargetDir == $orcaTrustedDir
      ${orIf} ${FileExists} "$orcaTargetDir\${UNINSTALL_FILENAME}"
        ${ExitDo}
      ${endIf}
      FindFirst $0 $1 "$orcaTargetDir\*.*"
      ${Do}
        ${if} $1 != "."
        ${andIf} $1 != ".."
          ${ExitDo}
        ${endIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
      ${if} $1 == ""
        ${ExitDo}
      ${endIf}
      StrCpy $orcaTargetDir "$orcaTargetDir\${PRODUCT_FILENAME}"
    ${Loop}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd

  ; Sets $orcaTargetDirWritable: the old install is removed before the new files are extracted, so
  ; finding out later that the folder is read-only would leave no Orca at all.
  Function orcaProbeTargetDir
    Push $0
    StrCpy $orcaTargetDirWritable "0"
    ClearErrors
    CreateDirectory $orcaTargetDir
    GetTempFileName $0 $orcaTargetDir
    ${ifNot} ${Errors}
    ${andIf} $0 != ""
      StrCpy $orcaTargetDirWritable "1"
      Delete $0
    ${endIf}
    ; Not recursive: only removes the folder if it is empty.
    RMDir $orcaTargetDir
    ClearErrors
    Pop $0
  FunctionEnd
!macroend

!macro customPageAfterChangeDir
  !insertmacro ORCA_INSTALL_DIRECTORY_FUNCTIONS

  Function orcaDirectoryLeave
    StrCpy $orcaTargetDir $INSTDIR
    Call orcaResolveTargetDir
    Call orcaProbeTargetDir
    ${if} $orcaTargetDirWritable != "1"
      MessageBox MB_OK|MB_ICONEXCLAMATION "${PRODUCT_NAME} cannot write to this folder. Choose another one.$\r$\n$\r$\n$orcaTargetDir"
      Abort
    ${endIf}
  FunctionEnd

  ; The skipped install-mode page precedes this one, so Back would lead nowhere.
  Function orcaDirectoryShow
    GetDlgItem $0 $HWNDPARENT 3
    ShowWindow $0 ${SW_HIDE}
  FunctionEnd

  ; $INSTDIR set in a directory page's leave function is overwritten, so apply it here.
  Function orcaInstFilesPre
    ${ifNot} ${isUpdated}
      StrCpy $INSTDIR $orcaTargetDir
    ${endIf}
  FunctionEnd

  !insertmacro skipPageIfUpdated
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW orcaDirectoryShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE orcaDirectoryLeave
  !insertmacro MUI_PAGE_DIRECTORY
  !define MUI_PAGE_CUSTOMFUNCTION_PRE orcaInstFilesPre
!macroend

!macro customFinishPage
  Function orcaStartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  ; An update relaunches Orca by itself instead of waiting for a click on Finish.
  Function orcaFinishPre
    ${if} ${isUpdated}
      HideWindow
      Call orcaStartApp
      !insertmacro quitSuccess
    ${endIf}
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION orcaStartApp
  !define MUI_PAGE_CUSTOMFUNCTION_PRE orcaFinishPre
  !insertmacro MUI_PAGE_FINISH
!macroend

; After a move, point the `orca` command's PATH entry at the new folder.
!macro ORCA_FOLLOW_MOVED_INSTALL
  ${if} $orcaPreviousInstallDir != ""
  ${andIf} $orcaPreviousInstallDir != $INSTDIR
    !insertmacro ORCA_REPLACE_USER_PATH_ENTRY "$orcaPreviousInstallDir\resources\bin" "$INSTDIR\resources\bin"
  ${endIf}
!macroend
