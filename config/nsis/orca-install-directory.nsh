; Assisted installer pages: folder choice on a manual install, unattended on an update.
; electron-builder's own page (allowToChangeInstallationDirectory) accepts any folder whose path
; contains "orca", and updates/uninstalls RMDir /r the install folder. So a folder that holds
; anything other than an Orca install gets an "Orca" subfolder instead.

!ifndef BUILD_UNINSTALLER
  ; MAX_PATH less the longest packaged file (179 characters in v1.4.321).
  !define ORCA_MAX_INSTALL_DIR_LENGTH 79
  Var /GLOBAL orcaTargetDir
  Var /GLOBAL orcaTargetDirProblem
  Var /GLOBAL orcaIsOrcaDir
  Var /GLOBAL orcaTrustedDir
  Var /GLOBAL orcaPreviousInstallDir
!endif

; Per-user only, as before: updates run unelevated. The one-click installer ignored /allusers, and
; the wizard would otherwise act on it before it looks at $isForceCurrentInstall.
!macro customInstallMode
  !define /redef isForAllUsers `"0" == "1"`
  StrCpy $isForceCurrentInstall "1"
!macroend

; With an empty or unexpanded InstallLocation, setup and the old uninstaller both miss the real install.
; Restore it from UninstallString, but only to a folder this setup may delete and can replace.
!macro ORCA_REPAIR_INSTALL_LOCATION
  ReadRegStr $orcaPreviousInstallDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} $orcaPreviousInstallDir == ""
  ${orIf} $orcaPreviousInstallDir == "$$installDir"
    ReadRegStr $orcaTargetDir HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    Push $orcaTargetDir
    Call GetInQuotes
    Call GetFileParent
    Pop $orcaTargetDir
    ; FileExists fails on a trailing backslash or a root; orcaInspectTargetDir would then see no folder.
    ${if} $orcaTargetDir != ""
    ${andIf} ${FileExists} $orcaTargetDir
    ${andIf} ${FileExists} "$orcaTargetDir\${APP_EXECUTABLE_FILENAME}"
      Call orcaInspectTargetDir
      ${if} $orcaIsOrcaDir == "1"
        Call orcaProbeTargetDir
        ${if} $orcaTargetDirProblem == ""
          WriteRegStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation $orcaTargetDir
        ${endIf}
      ${endIf}
    ${endIf}
  ${endIf}
!macroend

!macro ORCA_INIT_INSTALL_DIRECTORY
  ; A leftover per-machine registration must not turn a silent update into a UAC prompt.
  ${ifNot} ${UAC_IsInnerInstance}
    StrCpy $hasPerMachineInstallation "0"
    !insertmacro ORCA_REPAIR_INSTALL_LOCATION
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
      ${if} $orcaTargetDirProblem != ""
        SetErrorLevel 2
        Quit
      ${endIf}
    ${endIf}
  ${endIf}
  Pop $R0
  ClearErrors
!macroend

!macro ORCA_INSTALL_DIRECTORY_FUNCTIONS
  ; $orcaIsOrcaDir = "1" if $orcaTargetDir is missing, empty, or holds only an Orca install.
  ; Sync the names with windows-update-install-directory.ts.
  Function orcaInspectTargetDir
    Push $0
    Push $1
    Push $2
    StrCpy $orcaIsOrcaDir "1"
    ${if} ${FileExists} $orcaTargetDir
      FindFirst $0 $1 "$orcaTargetDir\*.*"
      ; Every readable folder lists ".", so nothing at all means its contents are unknown.
      ${if} $1 == ""
        StrCpy $orcaIsOrcaDir "0"
      ${endIf}
      ${Do}
        ${if} $1 == ""
          ${ExitDo}
        ${endIf}
        ${if} $1 != "."
        ${andIf} $1 != ".."
          StrCpy $2 $1 "" -4
          ${if} ${FileExists} "$orcaTargetDir\$1\*.*"
            ${if} $1 != "locales"
            ${andIf} $1 != "resources"
              StrCpy $orcaIsOrcaDir "0"
            ${endIf}
          ${elseIf} $2 != ".dll"
          ${andIf} $2 != ".pak"
          ${andIf} $1 != "${APP_EXECUTABLE_FILENAME}"
          ${andIf} $1 != "${UNINSTALL_FILENAME}"
          ${andIf} $1 != "icudtl.dat"
          ${andIf} $1 != "LICENSE.electron.txt"
          ${andIf} $1 != "LICENSES.chromium.html"
          ${andIf} $1 != "snapshot_blob.bin"
          ${andIf} $1 != "v8_context_snapshot.bin"
          ${andIf} $1 != "vk_swiftshader_icd.json"
            StrCpy $orcaIsOrcaDir "0"
          ${endIf}
          ; Without its uninstaller this is not an install, only similar files.
          ${ifNot} ${FileExists} "$orcaTargetDir\${UNINSTALL_FILENAME}"
            StrCpy $orcaIsOrcaDir "0"
          ${endIf}
        ${endIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
    ${endIf}
    ClearErrors
    Pop $2
    Pop $1
    Pop $0
  FunctionEnd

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
        ${ExitDo}
      ${endIf}
      Call orcaInspectTargetDir
      ${if} $orcaIsOrcaDir == "1"
        ${ExitDo}
      ${endIf}
      StrCpy $orcaTargetDir "$orcaTargetDir\${PRODUCT_FILENAME}"
    ${Loop}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd

  ; Sets $orcaTargetDirProblem, "" if usable: the old install is removed before the new files are
  ; extracted, so finding a problem later would leave no Orca at all.
  Function orcaProbeTargetDir
    Push $0
    Push $1
    StrCpy $orcaTargetDirProblem ""
    StrLen $0 $orcaTargetDir
    ${if} $0 > ${ORCA_MAX_INSTALL_DIR_LENGTH}
      StrCpy $orcaTargetDirProblem "This folder's path is too long for ${PRODUCT_NAME}."
    ${endIf}
    ; A ";" would split the PATH entry of the orca command.
    StrCpy $0 0
    ${Do}
      StrCpy $1 $orcaTargetDir 1 $0
      ${if} $1 == ";"
        StrCpy $orcaTargetDirProblem "${PRODUCT_NAME} cannot use a folder with a semicolon in its path."
      ${endIf}
      IntOp $0 $0 + 1
    ${LoopUntil} $1 == ""
    ${if} $orcaTargetDirProblem == ""
      StrCpy $1 "0"
      ${if} ${FileExists} $orcaTargetDir
        StrCpy $1 "1"
      ${endIf}
      ClearErrors
      CreateDirectory $orcaTargetDir
      GetTempFileName $0 $orcaTargetDir
      ${if} ${Errors}
      ${orIf} $0 == ""
        StrCpy $orcaTargetDirProblem "${PRODUCT_NAME} cannot write to this folder."
      ${else}
        Delete $0
      ${endIf}
      ${if} $1 == "0"
        RMDir $orcaTargetDir
      ${else}
        ; Updates delete and recreate the install folder, so its parent must allow new folders too.
        ClearErrors
        CreateDirectory "$orcaTargetDir.orca-probe"
        ${if} ${Errors}
          StrCpy $orcaTargetDirProblem "${PRODUCT_NAME} cannot write to this folder."
        ${endIf}
        RMDir "$orcaTargetDir.orca-probe"
      ${endIf}
    ${endIf}
    ClearErrors
    Pop $1
    Pop $0
  FunctionEnd
!macroend

!macro customPageAfterChangeDir
  !insertmacro ORCA_INSTALL_DIRECTORY_FUNCTIONS

  Function orcaDirectoryLeave
    StrCpy $orcaTargetDir $INSTDIR
    Call orcaResolveTargetDir
    Call orcaProbeTargetDir
    ${if} $orcaTargetDirProblem != ""
      MessageBox MB_OK|MB_ICONEXCLAMATION "$orcaTargetDirProblem Choose another one.$\r$\n$\r$\n$orcaTargetDir"
      Abort
    ${endIf}
    ; On a move the old uninstaller closes a running Orca without asking, so ask here.
    ${if} $orcaPreviousInstallDir != ""
    ${andIf} $orcaPreviousInstallDir != $orcaTargetDir
      StrCpy $0 "$orcaPreviousInstallDir\${APP_EXECUTABLE_FILENAME}"
      ; Same busy-file probe as orca-process-check.nsh: 32 is ERROR_SHARING_VIOLATION.
      System::Call "kernel32::CreateFileW(w r0, i 0x10002, i 0, p 0, i 3, i 0x80, p 0) p .r1 ?e"
      Pop $2
      ${if} $1 <> -1
        System::Call "kernel32::CloseHandle(p r1)"
      ${elseIf} $2 == 32
        ${if} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" IDCANCEL`
          Abort
        ${endIf}
      ${endIf}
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

  ; One-click did this too: Windows names the running install when asked to shut down.
  Function orcaInstFilesShow
    System::Call 'user32::ShutdownBlockReasonCreate(p $HWNDPARENT, w "$(installing)")'
  FunctionEnd

  !insertmacro skipPageIfUpdated
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW orcaDirectoryShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE orcaDirectoryLeave
  !insertmacro MUI_PAGE_DIRECTORY
  !define MUI_PAGE_CUSTOMFUNCTION_PRE orcaInstFilesPre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW orcaInstFilesShow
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
