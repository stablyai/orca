; electron-builder tests flags such as --updated with the StdUtils 1.14 plugin, which then frees memory
; it does not own when NSIS unloads it at exit. Where Windows ends a process on heap corruption
; ("Validate heap integrity" forced on, for example by company policy), setup and the uninstaller did
; their work and then died with 0xC0000374 (#48006). Read the command line without the plugin, by the
; same rules: /name or --name, the whole name in any case, an optional =value. Drop this file once
; electron-builder has its own fix (electron-userland/electron-builder#10721).

!include Util.nsh

!macroundef _StdU_TestParameter
!macro _StdU_TestParameter OUT NAME
  Push "${NAME}"
  ${CallArtificialFunction} ORCA_TEST_PARAMETER
  Pop ${OUT}
!macroend

; Replaces the flag name on the stack with "true" or "false". No LogicLib: this expands inside its
; conditions.
!macro ORCA_TEST_PARAMETER
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  StrCpy $4 "false"
  System::Call "kernel32::GetCommandLineW() p .r1"
  System::Call "shell32::CommandLineToArgvW(p r1, *i .r2) p .r1"
  ; $2 counts down to 1: argument 0 is the program.
  orcaNextArgument:
    IntCmp $2 1 orcaArgumentsDone orcaArgumentsDone
    IntOp $2 $2 - 1
    IntOp $3 $2 * ${NSIS_PTR_SIZE}
    IntOp $3 $1 + $3
    System::Call "*$3(w .r3)"
    StrCpy $5 $3 2
    StrCmp $5 "--" orcaCompareName
    StrCpy $5 $3 1
    StrCmp $5 "/" 0 orcaNextArgument
  orcaCompareName:
    StrLen $5 $5
    StrCpy $3 $3 "" $5
    StrCmp $3 $0 orcaFlagFound
    StrLen $5 "$0="
    StrCpy $3 $3 $5
    StrCmp $3 "$0=" 0 orcaNextArgument
  orcaFlagFound:
    StrCpy $4 "true"
  orcaArgumentsDone:
  System::Call "kernel32::LocalFree(p r1)"
  StrCpy $0 $4
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
!macroend
