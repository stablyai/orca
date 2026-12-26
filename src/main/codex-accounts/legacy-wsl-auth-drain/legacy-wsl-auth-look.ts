/** Read-only check whether a distro's retired Codex home holds a sign-in or an interrupted drain. */
import { WSL_CODEX_RUNTIME_HOME_SEGMENTS } from '../../pty/shell-startup/codex-home-wsl-env'
import {
  hasRecordedLegacyWslCodexPane,
  warmCodexPaneAccounts
} from '../../codex/configuration/homes/codex-pane-account-registry'
import { getCodexSelectionLaneKey } from '../../../shared/agent-accounts/codex/codex-selection-lane'
import { isWslHostFailureExitCode } from '../../wsl/execution/wsl-process-failure'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { noteWslAnswered } from './killed-wsl-boot'
import { DRAIN_MARKER_NAME } from './legacy-wsl-auth-drain-marker'

export const NO_SIGN_IN = 'ORCA_NO_LEGACY_SIGN_IN'
const SOMETHING_LEFT = 'ORCA_LEGACY_SIGN_IN_LEFT'
const ROOT_SEGMENTS = WSL_CODEX_RUNTIME_HOME_SEGMENTS.slice(0, -1)

/**
 * $1/$2: the segments below $HOME of both retired homes; $3: the drain marker below $HOME. Anything
 * it can't see into ends without an answer. The homes are read again last: a drain that gives up
 * puts the sign-in back from its leftovers.
 */
export const LEGACY_WSL_AUTH_LOOK_SCRIPT = `
case "$HOME" in /*) ;; *) exit 1 ;; esac
[ -d "$HOME" ] && [ -x "$HOME" ] || exit 1
present() { [ -e "$1" ] || [ -L "$1" ]; }
left() { echo ${SOMETHING_LEFT}; exit 0; }
no_sign_in() {
  at="$HOME"
  for part in $1; do
    at="$at/$part"
    present "$at" || return 0
    [ -d "$at" ] && [ -r "$at" ] && [ -x "$at" ] || exit 1
  done
  for sign_in in "$at/auth.json" "$at"/auth.json.orca-drain-source-*; do
    ! present "$sign_in" || left
  done
}
no_sign_in "$1"
no_sign_in "$2"
for leftover in "$HOME/$3".orca-drain-*; do
  case "$leftover" in *.orca-drain-session-watermark*) continue ;; esac
  ! present "$leftover" || left
done
no_sign_in "$1"
no_sign_in "$2"
echo ${NO_SIGN_IN}
`

export const LEGACY_WSL_AUTH_LOOK_ARGS = [
  WSL_CODEX_RUNTIME_HOME_SEGMENTS.join(' '),
  [...ROOT_SEGMENTS, 'active', 'wsl', 'home'].join(' '),
  [...ROOT_SEGMENTS, DRAIN_MARKER_NAME].join('/')
]

/** `left`: a sign-in, a leftover, or a Codex terminal still on the retired home. */
export type LegacyWslAuthFinding = 'free' | 'left' | 'unknown'

export async function lookForLegacyWslAuth(distro: string): Promise<LegacyWslAuthFinding> {
  try {
    const { code, stdout, timedOut, outputTruncated } = await runWslProcess({
      distro,
      loginPath: 'none',
      script: LEGACY_WSL_AUTH_LOOK_SCRIPT,
      args: LEGACY_WSL_AUTH_LOOK_ARGS,
      timeoutMs: 10_000,
      maxOutputBytes: 16 * 1024
    })
    await warmCodexPaneAccounts()
    const lines = stdout.split(/\r?\n/)
    if (code !== null && !timedOut && !isWslHostFailureExitCode(code)) {
      noteWslAnswered(distro)
    }
    if (
      lines.includes(SOMETHING_LEFT) ||
      hasRecordedLegacyWslCodexPane(getCodexSelectionLaneKey({ runtime: 'wsl', wslDistro: distro }))
    ) {
      return 'left'
    }
    const answered = code === 0 && !timedOut && !outputTruncated
    return answered && lines.includes(NO_SIGN_IN) ? 'free' : 'unknown'
  } catch {
    return 'unknown'
  }
}
