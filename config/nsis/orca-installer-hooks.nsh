; electron-builder accepts one nsis.include; keep every customInstall/customUnInstall hook here.

!include "${__FILEDIR__}\orca-command-line-flags.nsh"
!define ORCA_OLD_VERSION_REMOVAL "${__FILEDIR__}\orca-old-version-removal.nsh"
!include "${__FILEDIR__}\orca-process-check.nsh"
!include "${__FILEDIR__}\orca-user-path-cleanup.nsh"
!include "${__FILEDIR__}\orca-other-install-check.nsh"
!include "${__FILEDIR__}\orca-install-directory.nsh"
!include "${__FILEDIR__}\orca-daemon-host-stop.nsh"
!include "${__FILEDIR__}\orca-app-data-delete.nsh"

!ifndef BUILD_UNINSTALLER
  Var /GLOBAL orcaPreviousDisplayVersion

  ; Capture the installed DisplayVersion before uninstallOldVersion removes the key so a bridge
  ; build can detect first launch right after updating from a pre-bridge release (< 1.4.307).
  !macro customInit
    !insertmacro ORCA_INIT_INSTALL_DIRECTORY
    StrCpy $orcaPreviousDisplayVersion ""
    ReadRegStr $orcaPreviousDisplayVersion SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ${if} $orcaPreviousDisplayVersion == ""
        ReadRegStr $orcaPreviousDisplayVersion SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" "DisplayVersion"
      ${endIf}
    !endif
    ${if} $orcaPreviousDisplayVersion == ""
    ${andIf} $installMode == "all"
      ReadRegStr $orcaPreviousDisplayVersion HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
      !ifdef UNINSTALL_REGISTRY_KEY_2
        ${if} $orcaPreviousDisplayVersion == ""
          ReadRegStr $orcaPreviousDisplayVersion HKCU "${UNINSTALL_REGISTRY_KEY_2}" "DisplayVersion"
        ${endIf}
      !endif
    ${endIf}
    ClearErrors
  !macroend
!endif

; #10138/#23225: electron-builder’s APP_ASSOCIATE overwrites the extension’s default without backup,
; and APP_UNASSOCIATE never restores it. Register only additive ProgID/OpenWithProgids/SupportedTypes
; entries; never write the extension’s default handler. Sync extensions with isOsOpenedDocumentName().
!define MARKDOWN_PROGID "Orca.Markdown"
!define TABULAR_PROGID "Orca.Tabular"

!macro ORCA_REGISTER_DOCUMENT_OPEN_WITH EXT PROGID
  WriteRegNone SHELL_CONTEXT "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" "${EXT}" ""
!macroend

!macro ORCA_UNREGISTER_DOCUMENT_OPEN_WITH EXT PROGID
  DeleteRegValue SHELL_CONTEXT "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" "${EXT}"
!macroend

!macro ORCA_REGISTER_DOCUMENT_PROGID PROGID NAME
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}" "" "${NAME}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\shell\open" "" "Open with ${PRODUCT_NAME}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\shell\open\command" "" '"$appExe" "%1"'
!macroend

; keepShortcuts leaves the first install's .lnk untouched on update. If the shell resolved it while the
; old uninstaller had moved Orca.exe to $PLUGINSDIR\old-install, link tracking retargeted it there.
; Rewrite only a shortcut whose stored target is that moved copy, with the same args and AUMI as
; electron-builder's addStartMenuLink/addDesktopLink, so pins, taskbar grouping and any user
; customization (args, icon, hotkey, working dir) on a healthy shortcut are kept.
!macro ORCA_REWRITE_SHORTCUT LINK
  CreateShortCut "${LINK}" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors
  WinShell::SetLnkAUMI "${LINK}" "${APP_ID}"
!macroend

!define ORCA_CLSID_SHELL_LINK "{00021401-0000-0000-C000-000000000046}"
!define ORCA_IID_SHELL_LINK_W "{000214F9-0000-0000-C000-000000000046}"
!define ORCA_IID_PERSIST_FILE "{0000010b-0000-0000-C000-000000000046}"

; OUT: the link's stored target path (read without resolving), or "" if it can't be read.
!macro ORCA_READ_SHORTCUT_TARGET LINK OUT
  StrCpy ${OUT} ""
  System::Call 'ole32::CoCreateInstance(g "${ORCA_CLSID_SHELL_LINK}", p 0, i 1, g "${ORCA_IID_SHELL_LINK_W}", *p .R1) i .R0'
  ${if} $R0 == 0
    System::Call '$R1->0(g "${ORCA_IID_PERSIST_FILE}", *p .R2) i .R0'
    ${if} $R0 == 0
      ; IPersistFile::Load, then IShellLinkW::GetPath.
      System::Call '$R2->5(w "${LINK}", i 0) i .R0'
      ${if} $R0 == 0
        System::Call '$R1->3(w .R3, i ${NSIS_MAX_STRLEN}, p 0, i 0) i .R0'
        ${if} $R0 == 0
          StrCpy ${OUT} $R3
        ${endIf}
      ${endIf}
      System::Call '$R2->2()'
    ${endIf}
    System::Call '$R1->2()'
  ${endIf}
!macroend

; A shortcut that starts another install (the taskbar pin is shared by per-user and per-machine
; installs), this install, or an unreadable target is left alone.
!macro ORCA_REPAIR_MOVED_SHORTCUT LINK
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  StrCpy $R5 "${LINK}"
  ${if} ${FileExists} $R5
    !insertmacro ORCA_READ_SHORTCUT_TARGET $R5 $R4
    StrCpy $R1 "\old-install\${APP_EXECUTABLE_FILENAME}"
    StrLen $R2 $R1
    IntOp $R2 0 - $R2
    StrCpy $R0 $R4 "" $R2
    ${if} $R0 == $R1
      !insertmacro ORCA_REWRITE_SHORTCUT $R5
    ${elseIf} $orcaPreviousInstallDir != $INSTDIR
    ${andIf} $R4 == "$orcaPreviousInstallDir\${APP_EXECUTABLE_FILENAME}"
      !insertmacro ORCA_REWRITE_SHORTCUT $R5
    ${endIf}
  ${endIf}
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

; Electron checks icudtl.dat before Orca's runtime ACL repair can run (#71886).
!macro ORCA_REPAIR_PACKAGE_ACCESS
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  ; /D can point at an unrelated directory. Only repair a dedicated, non-junction app folder.
  ${GetFileName} "$INSTDIR" $0
  ${if} $0 != "${APP_FILENAME}"
    Goto orca_package_access_done
  ${endIf}
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r0'
  IntOp $0 $0 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
  ${if} $0 != 0
    Goto orca_package_access_done
  ${endIf}
  StrCpy $0 "$INSTDIR\icudtl.dat"
  System::Call 'advapi32::GetNamedSecurityInfoW(w r0, i 1, i 4, p 0, p 0, *p .r1, p 0, *p .r0) i .r2'
  ${if} $2 == 0
    System::Call 'advapi32::ConvertSecurityDescriptorToStringSecurityDescriptorW(p r0, i 1, i 4, *p .r1, p 0) i .r2'
    System::Call 'kernel32::LocalFree(p r0)'
    ${if} $2 != 0
      ; Match package SIDs in the full DACL. SDDL spells ALL APPLICATION PACKAGES as AC.
      System::Call 'shlwapi::StrStrW(p r1, w ";;;S-1-15-2-") p .r0'
      System::Call 'shlwapi::StrStrW(p r1, w ";;;AC)") p .r2'
      System::Call 'shlwapi::StrStrW(p r1, w ";;;S-1-15-2-2)") p .r3'
      System::Call 'shlwapi::StrStrW(p r1, w "D:P") p .r4' ; Protected files cannot inherit the repair.
      System::Call 'kernel32::LocalFree(p r1)'
      ${if} $0 != 0
      ${andIf} $2 == 0
      ${andIf} $3 == 0
      ${andIf} $4 == 0
        ; The sandbox also reads DLLs. Match the runtime repair's inheritable restricted-package grant.
        nsExec::Exec '"$SYSDIR\icacls.exe" "$INSTDIR" /grant *S-1-15-2-2:(OI)(CI)(RX) /Q'
        Pop $0 ; Best effort. Never abort installation on a permissions error.
      ${endIf}
    ${endIf}
  ${endIf}
orca_package_access_done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro customInstall
  !insertmacro ORCA_REPAIR_PACKAGE_ACCESS
  !insertmacro ORCA_REGISTER_DOCUMENT_PROGID "${MARKDOWN_PROGID}" "Markdown Document"
  !insertmacro ORCA_REGISTER_DOCUMENT_PROGID "${TABULAR_PROGID}" "Tabular Document"
  !insertmacro ORCA_REGISTER_DOCUMENT_OPEN_WITH ".md" "${MARKDOWN_PROGID}"
  !insertmacro ORCA_REGISTER_DOCUMENT_OPEN_WITH ".markdown" "${MARKDOWN_PROGID}"
  !insertmacro ORCA_REGISTER_DOCUMENT_OPEN_WITH ".mdx" "${MARKDOWN_PROGID}"
  !insertmacro ORCA_REGISTER_DOCUMENT_OPEN_WITH ".csv" "${TABULAR_PROGID}"
  !insertmacro ORCA_REGISTER_DOCUMENT_OPEN_WITH ".tsv" "${TABULAR_PROGID}"
  !insertmacro ORCA_REPAIR_MOVED_SHORTCUT "$newStartMenuLink"
  !insertmacro ORCA_REPAIR_MOVED_SHORTCUT "$newDesktopLink"
  !insertmacro ORCA_REPAIR_MOVED_SHORTCUT "$QUICKLAUNCH\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk"
  ; Why: Explorer caches the association list until told otherwise.
  System::Call "shell32::SHChangeNotify(i,i,i,i) (0x08000000, 0x1000, 0, 0)"
  !ifndef BUILD_UNINSTALLER
    !insertmacro ORCA_FOLLOW_MOVED_INSTALL
    ; COMPAT(win-onehop-bridge): remove once SignPath->Azure switch completes and bridge release B is retired.
    ; Sync filename with WINDOWS_UPDATE_ORIGIN_FILENAME in src/main/updater/windows-bridge-onehop/config.ts.
    Delete "$INSTDIR\resources\windows-update-origin.txt"
    ${if} ${isUpdated}
    ${andIf} $orcaPreviousDisplayVersion != ""
      Push $R0
      ClearErrors
      FileOpen $R0 "$INSTDIR\resources\windows-update-origin.txt" w
      ${ifNot} ${Errors}
        FileWrite $R0 "$orcaPreviousDisplayVersion"
        FileClose $R0
      ${endIf}
      ClearErrors
      Pop $R0
    ${endIf}
  !endif
  !insertmacro ORCA_REMOVE_INSTALL_LOCK
!macroend

; Relocated hosts escape $INSTDIR’s process/file sweep, surviving updates but requiring real-uninstall cleanup.
; Keep ${isUpdated}: uninstallOldVersion runs this hook on every update and must preserve terminals.
; Sync LOCALAPPDATA root with LOCAL_HOST_ROOT_NAME in
; src/main/daemon/executable-host/windows/daemon-host-relocation.ts.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Push $0
    Push $1
    Push $2
    ; The verbatim app exe and an older renamed host both need cleanup, scoped to the current user
    ; like upstream KILL_PROCESS. NSIS expands USERNAME directly, avoiding two cmd.exe spawns.
    ReadEnvStr $1 USERNAME
    ${if} $1 == ""
      ; taskkill rejects an empty user filter and kills nothing. Fall back unfiltered if the normally set USERNAME is absent.
      StrCpy $2 ""
    ${else}
      StrCpy $2 '/FI "USERNAME eq $1"'
    ${endIf}
    nsExec::Exec 'taskkill /F /IM "${APP_EXECUTABLE_FILENAME}" $2'
    Pop $0
    nsExec::Exec 'taskkill /F /IM "orca-terminal-daemon.exe" $2'
    Pop $0
    ; WSL hosts: the detached wsl.exe holders and each host's server keep their distros running. Orca
    ; ends only the holders its profile recorded, each checked by pid, start time and command line.
    ; The last install for this user also stops each recorded host's server in a running distro: the
    ; HKCU/HKLM twin shares this userData, its host records and those servers, so it keeps them.
    ; Only a userData with a holder folder or WSL host records launches it: everyone who never ran a
    ; WSL host sees nothing here. These are the folders Electron's userData (app.getName()) can be, as the
    ; deleteAppData step lists them; a custom --user-data-dir can't be known here.
    ; Sync the flags with WSL_HOLDER_UNINSTALL_FLAG and WSL_SERVER_UNINSTALL_FLAG in
    ; src/main/startup/uninstall/wsl-holder-uninstall-preflight.ts.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}
    !insertmacro ORCA_STOP_DAEMON_HOSTS
    ; The daemons ended above did not crash; sync with src/main/daemon/launch/bun-daemon-run-record.ts.
    Delete "$APPDATA\${APP_FILENAME}\daemon\bun-daemon-run-*.json"
    !ifdef APP_PRODUCT_FILENAME
      Delete "$APPDATA\${APP_PRODUCT_FILENAME}\daemon\bun-daemon-run-*.json"
    !endif
    !ifdef APP_PACKAGE_NAME
      Delete "$APPDATA\${APP_PACKAGE_NAME}\daemon\bun-daemon-run-*.json"
    !endif
    StrCpy $1 ""
    StrCpy $2 ""
    ${if} ${FileExists} "$APPDATA\${APP_FILENAME}\wsl-distro-holders\*.json"
      StrCpy $1 "1"
    ${endIf}
    ${if} ${FileExists} "$APPDATA\${APP_FILENAME}\orca-wsl-host-deployments.json"
      StrCpy $2 "1"
    ${endIf}
    !ifdef APP_PRODUCT_FILENAME
      ${if} ${FileExists} "$APPDATA\${APP_PRODUCT_FILENAME}\wsl-distro-holders\*.json"
        StrCpy $1 "1"
      ${endIf}
      ${if} ${FileExists} "$APPDATA\${APP_PRODUCT_FILENAME}\orca-wsl-host-deployments.json"
        StrCpy $2 "1"
      ${endIf}
    !endif
    !ifdef APP_PACKAGE_NAME
      ${if} ${FileExists} "$APPDATA\${APP_PACKAGE_NAME}\wsl-distro-holders\*.json"
        StrCpy $1 "1"
      ${endIf}
      ${if} ${FileExists} "$APPDATA\${APP_PACKAGE_NAME}\orca-wsl-host-deployments.json"
        StrCpy $2 "1"
      ${endIf}
    !endif
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
    ${if} $2 == "1"
      !insertmacro ORCA_OTHER_INSTALL_STATE $2
    ${endIf}
    ${if} $2 == "none"
      nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --orca-uninstall-release-wsl-holders --orca-uninstall-stop-wsl-servers'
      Pop $0
    ${elseIf} $1 == "1"
      nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --orca-uninstall-release-wsl-holders'
      Pop $0
    ${endIf}
    ; Agent hook entries call the ~/.orca\agent-hooks scripts by bare path. Those scripts outlive the
    ; app, but once that folder is removed every agent fails a hook per event, so the last Orca for
    ; this user takes the entries out. Another install, or an unreadable registry, keeps them.
    ; Best effort: the exit code never blocks uninstall.
    ; Sync the flag with AGENT_HOOKS_UNINSTALL_FLAG in src/main/startup/uninstall/agent-hooks-uninstall-preflight.ts.
    !insertmacro ORCA_OTHER_INSTALL_STATE $1
    ${if} $1 == "none"
      nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --orca-uninstall-remove-agent-hooks'
      Pop $0
    ${endIf}
    ; The `orca` command's PATH entry (Settings → Command line) would otherwise outlive the app.
    !insertmacro ORCA_REMOVE_USER_PATH_ENTRY "$INSTDIR\resources\bin"
    ; Remove relocated daemon-host mirrors only when no other install remains for this user.
    ; Under per-machine ($installMode == "all"), switch to current so $LOCALAPPDATA resolves to
    ; AppData\Local instead of C:\ProgramData.
    ${if} $1 == "none"
      ; Give the OS a moment to release the image lock before removing the tree.
      Sleep 500
      ${if} $installMode == "all"
        SetShellVarContext current
      ${endIf}
      RMDir /r "$LOCALAPPDATA\Orca\daemon-host"
      RMDir /r "$LOCALAPPDATA\Orca\daemon-host-profiles"
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endIf}
    ${endIf}
    Pop $2
    Pop $1
    Pop $0
  ${endIf}
  ; customInstall rewrites associations on every update, so remove them during uninstallOldVersion too.
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${MARKDOWN_PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${TABULAR_PROGID}"
  !insertmacro ORCA_UNREGISTER_DOCUMENT_OPEN_WITH ".md" "${MARKDOWN_PROGID}"
  !insertmacro ORCA_UNREGISTER_DOCUMENT_OPEN_WITH ".markdown" "${MARKDOWN_PROGID}"
  !insertmacro ORCA_UNREGISTER_DOCUMENT_OPEN_WITH ".mdx" "${MARKDOWN_PROGID}"
  !insertmacro ORCA_UNREGISTER_DOCUMENT_OPEN_WITH ".csv" "${TABULAR_PROGID}"
  !insertmacro ORCA_UNREGISTER_DOCUMENT_OPEN_WITH ".tsv" "${TABULAR_PROGID}"
  System::Call "shell32::SHChangeNotify(i,i,i,i) (0x08000000, 0x1000, 0, 0)"
  !insertmacro ORCA_DELETE_APP_DATA
!macroend
