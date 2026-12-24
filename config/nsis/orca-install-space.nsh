; electron-builder keeps the archive and 7z-out in $PLUGINSDIR while copying into $INSTDIR.
Var /GLOBAL orcaInstallMiB
Var /GLOBAL orcaStageMiB
Var /GLOBAL orcaSetupMiB
Var /GLOBAL orcaPreviousDir
Var /GLOBAL orcaCreditRoot
Var /GLOBAL orcaUncreditedMiB
Var /GLOBAL orcaRelaunchOnFull

; Drive letters and folder mounts can alias one volume. Shares may have only a mount path.
!macro ORCA_SPACE_VOLUME PATH ROOT ID
  StrCpy ${ROOT} ""
  StrCpy ${ID} ""
  StrCpy $0 "${PATH}"
  System::Call "kernel32::GetVolumePathNameW(w r0, w .r1, i ${NSIS_MAX_STRLEN}) i .r2"
  ${If} $2 != 0
    StrCpy ${ROOT} $1
    StrCpy ${ID} $1
    System::Call "kernel32::GetVolumeNameForVolumeMountPointW(w r1, w .r0, i ${NSIS_MAX_STRLEN}) i .r2"
    ${If} $2 != 0
      StrCpy ${ID} $0
    ${EndIf}
  ${EndIf}
!macroend

!macro ORCA_FILE_MIB PATH OUT
  StrCpy ${OUT} 0
  ClearErrors
  FileOpen $0 "${PATH}" r
  ${IfNot} ${Errors}
    System::Call "kernel32::GetFileSizeEx(p r0, *l .r1) i .r2"
    FileClose $0
    ${If} $2 != 0
      System::Int64Op $1 / 1048576
      Pop ${OUT}
    ${EndIf}
  ${EndIf}
!macroend

; Skip an unmeasurable volume. Only a measured shortage for the calling user blocks setup.
!macro ORCA_REQUIRE_SPACE ROOT MIB
  ${If} ${ROOT} != ""
    StrCpy $0 "${ROOT}"
    System::Call "kernel32::GetDiskFreeSpaceExW(w r0, *l .r1, p 0, p 0) i .r2"
    ${If} $2 != 0
      System::Int64Op $1 / 1048576
      Pop $1
      ${If} $1 L< ${MIB}
        StrCpy $4 "$(^SpaceRequired)${MIB} MiB$\r$\n$(^SpaceAvailable)$1 MiB"
        Goto orcaSpaceFull
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro ORCA_REPORT_DISK_FULL
  ; A silent cancellation in the shutdown loop must also return ERROR_DISK_FULL.
  SetErrorLevel 112
  System::Call "kernel32::FormatMessageW(i 0x1200, p 0, i 112, i 0, w .r1, i ${NSIS_MAX_STRLEN}, p 0)"
  MessageBox MB_OK|MB_ICONSTOP "$0$\r$\n$1$\r$\n$4" /SD IDOK
  ${If} ${isUpdated}
  ${AndIf} ${isForceRun}
  ${AndIf} $orcaPreviousDir != ""
  ${AndIf} ${FileExists} "$orcaPreviousDir\${APP_EXECUTABLE_FILENAME}"
    StrCpy $orcaRelaunchOnFull "$orcaPreviousDir\${APP_EXECUTABLE_FILENAME}"
  ${EndIf}
!macroend

!macro ORCA_QUIT_ON_FULL
  !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
  ${If} $orcaRelaunchOnFull != ""
    ${StdUtils.ExecShellAsUser} $0 "$orcaRelaunchOnFull" "open" ""
  ${EndIf}
  Quit
!macroend

!macro ORCA_CHECK_INSTALL_SPACE
  StrCpy $orcaRelaunchOnFull ""
  StrCpy $orcaCreditRoot ""
  ; Single-arch builds: unpacked KiB plus 32 MiB per tree for cluster slack and metadata.
  IntOp $orcaInstallMiB ${ESTIMATED_SIZE} + 1023
  IntOp $orcaInstallMiB $orcaInstallMiB / 1024
  IntOp $orcaInstallMiB $orcaInstallMiB + 32
  !insertmacro ORCA_FILE_MIB "$EXEPATH" $orcaSetupMiB
  IntOp $orcaSetupMiB $orcaSetupMiB + 1
  IntOp $orcaStageMiB $orcaInstallMiB + $orcaSetupMiB

  !insertmacro ORCA_SPACE_VOLUME "$INSTDIR" $R0 $R1
  !insertmacro ORCA_SPACE_VOLUME "$PLUGINSDIR" $R2 $R3

  ; /D can point elsewhere. Keep the registered volume ID in $R6 and its credit in $3.
  StrCpy $3 0
  ReadRegStr $orcaPreviousDir SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ReadRegStr $R7 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  !insertmacro GetInQuotes $R7 $R7
  ReadRegDWORD $R8 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "EstimatedSize"
  ${If} $orcaPreviousDir != ""
  ${AndIf} ${FileExists} "$orcaPreviousDir\${APP_EXECUTABLE_FILENAME}"
  ${AndIf} ${FileExists} "$R7"
  ${AndIf} $R8 > 0
    !insertmacro ORCA_SPACE_VOLUME "$orcaPreviousDir" $R4 $R6
    IntOp $3 $R8 / 1024
    ; A stale estimate must never cancel the budget for a second tree or the archive.
    ${If} $3 > $orcaInstallMiB
      StrCpy $3 $orcaInstallMiB
    ${EndIf}
  ${EndIf}

  ; Setup overwrites the current user's cache after installing the app. Count only growth
  ; on a volume also needed for extraction or installation.
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  StrCpy $R7 "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
  !insertmacro ORCA_SPACE_VOLUME "$R7" $R4 $R5
  !insertmacro ORCA_FILE_MIB "$R7" $R8
  ${If} $orcaSetupMiB L> $R8
    IntOp $R8 $orcaSetupMiB - $R8
    ${If} $R5 == $R3
      IntOp $orcaStageMiB $orcaStageMiB + $R8
    ${ElseIf} $R5 == $R1
      IntOp $orcaInstallMiB $orcaInstallMiB + $R8
    ${EndIf}
  ${EndIf}
  ${If} $R1 == $R3
    IntOp $orcaStageMiB $orcaStageMiB + $orcaInstallMiB
  ${EndIf}

  ; Save the full budget for the one volume relying on uninstallOldVersion.
  ${If} $3 > 0
  ${AndIf} $R6 != ""
    ${If} $R6 == $R3
      StrCpy $orcaCreditRoot $R2
      StrCpy $orcaUncreditedMiB $orcaStageMiB
      IntOp $orcaStageMiB $orcaStageMiB - $3
    ${ElseIf} $R6 == $R1
      StrCpy $orcaCreditRoot $R0
      StrCpy $orcaUncreditedMiB $orcaInstallMiB
      IntOp $orcaInstallMiB $orcaInstallMiB - $3
    ${EndIf}
  ${EndIf}
  ${If} $R1 != $R3
    !insertmacro ORCA_REQUIRE_SPACE $R0 $orcaInstallMiB
  ${EndIf}
  !insertmacro ORCA_REQUIRE_SPACE $R2 $orcaStageMiB
  Goto orcaSpaceReady

  orcaSpaceFull:
    !insertmacro ORCA_REPORT_DISK_FULL
    ; Only a requested restart needs to wait for the outgoing app.
    ${If} $orcaRelaunchOnFull == ""
      Quit
    ${EndIf}
  orcaSpaceReady:
    ClearErrors
!macroend

; Replaces electron-builder's SHELL_CONTEXT result handler. A failed launch normally
; continues to extraction, whereas a nonzero uninstaller exit must still abort setup.
!macro customUnInstallCheck
  ${If} ${Errors}
    DetailPrint "Unable to launch the previous uninstaller."
  ${ElseIf} $R0 != 0
    !insertmacro ORCA_RELEASE_OWNED_INSTALL_LOCK
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    SetErrorLevel 2
    Quit
  ${ElseIf} $orcaCreditRoot == ""
  ${OrIfNot} ${FileExists} "$orcaPreviousDir\${APP_EXECUTABLE_FILENAME}"
    Return
  ${EndIf}

  !insertmacro ORCA_REQUIRE_SPACE $orcaCreditRoot $orcaUncreditedMiB
  Return
  orcaSpaceFull:
    !insertmacro ORCA_REPORT_DISK_FULL
    !insertmacro ORCA_QUIT_ON_FULL
!macroend
