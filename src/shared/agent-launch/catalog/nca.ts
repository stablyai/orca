import type { TuiAgentConfigSource } from './tui-agent-config-types'

// The NCA app ships a matched CLI, ACP adapter and server independent of PATH.
const NCA_MACOS_BIN = '/Applications/NCA.app/Contents/Resources/binaries'
export const NCA_MACOS_CLI = `${NCA_MACOS_BIN}/nca`
export const NCA_MACOS_ACP = `${NCA_MACOS_BIN}/nca-acp`
export const NCA_MACOS_SERVER = `${NCA_MACOS_BIN}/nca-next`

export const NCA_TUI_CONFIG: TuiAgentConfigSource = {
  detectCmd: 'nca',
  launchCmdByPlatform: { darwin: NCA_MACOS_CLI },
  promptInjectionMode: 'argv',
  argvPromptSeparator: '--'
}
