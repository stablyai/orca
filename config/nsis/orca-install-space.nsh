; electron-builder keeps the embedded archive and 7z-out in $PLUGINSDIR while copying into
; $INSTDIR, then caches setup in LocalAppData. Don't count on reclaiming the old install.
Var /GLOBAL orcaInstallMiB
Var /GLOBAL orcaStageMiB
Var /GLOBAL orcaSetupMiB

; Resolve even a not-yet-created install directory. A drive letter and a mounted folder
; can name the same volume; fall back to the mount path for shares without a volume GUID.
!macro ORCA_SPACE_VOLUME PATH ROOT ID
  StrCpy $0 "${PATH}"
  System::Call "kernel32::GetVolumePathNameW(w r0, w .r1, i ${NSIS_MAX_STRLEN}) i .r2 ?e"
  Pop $3
  ${If} $2 == 0
    Goto orcaSpaceError
  ${EndIf}
  StrCpy ${ROOT} $1
  System::Call "kernel32::GetVolumeNameForVolumeMountPointW(w r1, w .r0, i ${NSIS_MAX_STRLEN}) i .r2"
  ${If} $2 != 0
    StrCpy ${ID} $0
  ${Else}
    StrCpy ${ID} $1
  ${EndIf}
!macroend

!macro ORCA_REQUIRE_SPACE ROOT MIB
  StrCpy $0 "${ROOT}"
  ; Use the caller's quota and keep the byte count 64-bit in the 32-bit installer.
  System::Call "kernel32::GetDiskFreeSpaceExW(w r0, *l .r1, p 0, p 0) i .r2 ?e"
  Pop $3
  ${If} $2 == 0
    Goto orcaSpaceError
  ${EndIf}
  System::Int64Op $1 / 1048576
  Pop $1
  ${If} $1 L< ${MIB}
    StrCpy $3 112 ; ERROR_DISK_FULL
    StrCpy $4 "$\r$\n$(^SpaceRequired)${MIB} MiB$\r$\n$(^SpaceAvailable)$1 MiB"
    Goto orcaSpaceError
  ${EndIf}
!macroend

!macro ORCA_CHECK_INSTALL_SPACE
  InitPluginsDir
  System::Store "S"
  StrCpy $4 ""
  ; Orca ships separate x64 and arm64 installers. ESTIMATED_SIZE is the unpacked KiB
  ; for this build. Round up and allow 32 MiB per tree for cluster slack and metadata.
  IntOp $orcaInstallMiB ${ESTIMATED_SIZE} + 1023
  IntOp $orcaInstallMiB $orcaInstallMiB / 1024
  IntOp $orcaInstallMiB $orcaInstallMiB + 32

  ; Setup bounds the embedded archive. Budget another unpacked tree if it can't be measured.
  StrCpy $orcaSetupMiB $orcaInstallMiB
  ClearErrors
  FileOpen $0 "$EXEPATH" r
  ${IfNot} ${Errors}
    System::Call "kernel32::GetFileSizeEx(p r0, *l .r1) i .r2"
    FileClose $0
    ${If} $2 != 0
      System::Int64Op $1 / 1048576
      Pop $orcaSetupMiB
      IntOp $orcaSetupMiB $orcaSetupMiB + 1
    ${EndIf}
  ${EndIf}
  IntOp $orcaStageMiB $orcaInstallMiB + $orcaSetupMiB

  !insertmacro ORCA_SPACE_VOLUME "$INSTDIR" $R0 $R1
  !insertmacro ORCA_SPACE_VOLUME "$PLUGINSDIR" $R2 $R3
  !insertmacro ORCA_SPACE_VOLUME "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $R4 $R5
  ${If} $R5 == $R3
    IntOp $orcaStageMiB $orcaStageMiB + $orcaSetupMiB
  ${ElseIf} $R5 == $R1
    IntOp $orcaInstallMiB $orcaInstallMiB + $orcaSetupMiB
  ${Else}
    !insertmacro ORCA_REQUIRE_SPACE $R4 $orcaSetupMiB
  ${EndIf}
  ${If} $R1 == $R3
    IntOp $orcaStageMiB $orcaStageMiB + $orcaInstallMiB
  ${Else}
    !insertmacro ORCA_REQUIRE_SPACE $R0 $orcaInstallMiB
  ${EndIf}
  !insertmacro ORCA_REQUIRE_SPACE $R2 $orcaStageMiB
  System::Store "L"
  Goto orcaSpaceReady

  orcaSpaceError:
    ; Use Windows' localized error and NSIS's localized space labels. /S must never block.
    System::Call "kernel32::FormatMessageW(i 0x1200, p 0, i r3, i 0, w .r1, i ${NSIS_MAX_STRLEN}, p 0)"
    MessageBox MB_OK|MB_ICONSTOP "$0$\r$\n$1$4" /SD IDOK
    SetErrorLevel $3
    Quit
  orcaSpaceReady:
    ClearErrors
!macroend
