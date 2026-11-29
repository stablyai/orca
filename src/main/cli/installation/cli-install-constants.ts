import {
  CLI_COMMAND_NAME,
  CLI_DEV_COMMAND_NAME
} from '../../../shared/app-lifecycle/identity/product-identity'

export const DEFAULT_MAC_COMMAND_PATH = `/usr/local/bin/${CLI_COMMAND_NAME}`
export const DEV_COMMAND_NAME = CLI_DEV_COMMAND_NAME
export const DEV_LAUNCHER_DIR = ['cli', 'bin'] as const
// Cold PowerShell start plus the WM_SETTINGCHANGE broadcast exceeded 5 s on low-spec machines.
export const WINDOWS_PATH_WRITE_TIMEOUT_MS = 15_000
