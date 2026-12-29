; Stops every process whose image is under $LOCALAPPDATA\Orca\daemon-host-profiles: the terminal daemon
; on Bun (orca-runtime-<hash>.exe) and the terminal hosts, whose exit ends their shells. The path is
; per user, so another user's processes never match. It is shared by all of this user's installs, like
; the Orca.exe name that stops their Node daemons. Only for a real uninstall: updates keep terminals.
; Best effort: a process it cannot open is skipped, and it gives up after ORCA_DAEMON_HOST_STOP_PASSES.
; Call with SetShellVarContext current, or $LOCALAPPDATA is C:\ProgramData.
!define ORCA_DAEMON_HOST_STOP_PASSES 30

!if ${NSIS_PTR_SIZE} != 4
  !error "orca-daemon-host-stop.nsh assumes a 32-bit NSIS (PROCESSENTRY32W is 556 bytes)"
!endif

!macro ORCA_STOP_DAEMON_HOSTS
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  StrCpy $0 "$LOCALAPPDATA\Orca\daemon-host-profiles\"
  StrLen $1 $0
  ${If} ${FileExists} "$LOCALAPPDATA\Orca\daemon-host-profiles\*.*"
    ; Rescan until nothing is left: a daemon can start a host while a pass runs, and an ending process
    ; keeps its file locked for a moment.
    ${For} $2 1 ${ORCA_DAEMON_HOST_STOP_PASSES}
      StrCpy $3 0
      System::Call "kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .r4"
      System::Alloc 556
      Pop $5
      ${If} $4 <> -1
      ${AndIf} $5 <> 0
        System::Call "*$5(i 556)"
        System::Call "kernel32::Process32FirstW(p r4, p r5) i .r6"
        ${DoWhile} $6 <> 0
          System::Call "*$5(i, i, i .r7)"
          ; PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE
          System::Call "kernel32::OpenProcess(i 0x1001, i 0, i r7) p .r7"
          ${If} $7 <> 0
            System::Call "kernel32::QueryFullProcessImageNameW(p r7, i 0, w .r8, *i ${NSIS_MAX_STRLEN}) i .r6"
            ${If} $6 <> 0
              StrCpy $8 $8 $1
              ${If} $8 == $0
                IntOp $3 $3 + 1
                System::Call "kernel32::TerminateProcess(p r7, i 1)"
              ${EndIf}
            ${EndIf}
            System::Call "kernel32::CloseHandle(p r7)"
          ${EndIf}
          System::Call "kernel32::Process32NextW(p r4, p r5) i .r6"
        ${Loop}
      ${EndIf}
      ${If} $5 <> 0
        System::Free $5
      ${EndIf}
      ${If} $4 <> -1
        System::Call "kernel32::CloseHandle(p r4)"
      ${EndIf}
      ${If} $3 = 0
        ${ExitFor}
      ${EndIf}
      Sleep 100
    ${Next}
  ${EndIf}
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
