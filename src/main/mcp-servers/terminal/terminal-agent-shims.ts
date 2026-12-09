// Agent-named shims first on a local POSIX terminal's PATH: an agent typed at the prompt asks
// `orca agent exec` for the launch a + button gives it (Orca's MCP servers), else runs as typed.
import { join } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'

export const TERMINAL_AGENT_SHIM_DIR_ENV = 'ORCA_AGENT_SHIM_DIR'
/** Set for the agent a shim runs, so agents it starts in turn run as typed. */
export const TERMINAL_AGENT_EXEC_ENV = 'ORCA_TERMINAL_AGENT_EXEC'
const DIR = 'terminal-agent-shims'
/** Marks a shim folder; every Orca's is skipped when a shim looks for the real binary. */
export const TERMINAL_AGENT_SHIM_SENTINEL = '.orca-agent-shims'

/** The shim each agent name gets; `cli` is this Orca's CLI launcher. */
export function terminalAgentShimScript(cli: string): string {
  return `#!/bin/sh
# Orca terminal agent shim: runs this agent with Orca's MCP servers, else exactly as typed.
name=\${0##*/}
real=
ifs=$IFS
IFS=:
set -f
for dir in $PATH; do
  [ -n "$dir" ] || dir=.
  [ -e "$dir/${TERMINAL_AGENT_SHIM_SENTINEL}" ] && continue
  if [ -f "$dir/$name" ] && [ -x "$dir/$name" ]; then
    real=$dir/$name
    break
  fi
done
set +f
IFS=$ifs
case $real in
  /*) ;;
  # A relative PATH entry; the runtime only takes an absolute binary.
  ?*) real=$PWD/$real ;;
esac
if [ -z "$real" ]; then
  printf '%s: command not found\\n' "$name" >&2
  exit 127
fi
cli=${quotePosixShell(cli)}
# Only a CLI answer is evaluated, never a \`launch\` inherited from the environment.
launch=
# Interactive only: probes such as \`codex --help </dev/null\` must stay fast.
if [ -z "\${${TERMINAL_AGENT_EXEC_ENV}:-}" ] && [ -n "\${ORCA_TERMINAL_HANDLE:-}" ] && [ -t 0 ] && [ -t 1 ] && [ -x "$cli" ]; then
  launch=$("$cli" agent exec "$name" "$real" -- "$@" 2>/dev/null) || launch=
fi
export ${TERMINAL_AGENT_EXEC_ENV}=1
[ -n "\${launch:-}" ] && eval "$launch"
exec "$real" "$@"
`
}

/** The folder and CLI the shims were last written for in this run. */
let writtenFor: string | null = null

async function writeShims(dir: string, script: string): Promise<void> {
  const { terminalMcpAdapterFor } = await import('./terminal-mcp-adapters')
  await mkdir(dir, { recursive: true, mode: 0o755 })
  await writePluginFileAtomically(join(dir, TERMINAL_AGENT_SHIM_SENTINEL), '', { mode: 0o644 })
  // An agent whose id is the CLI it runs, so a typed command names it; not `orca claude-teams`.
  const names = Object.keys(TUI_AGENT_CONFIG)
    .filter(isTuiAgent)
    .filter((agent) => {
      const adapter = terminalMcpAdapterFor(agent)
      return adapter && !adapter.launcher && adapter.executables.includes(agent)
    })
  for (const name of names) {
    const path = join(dir, name)
    const current = await readFile(path, 'utf8').catch(() => null)
    if (current !== script) {
      // A shell may be reading the old one; a rename never hands it a half-written file.
      await writePluginFileAtomically(path, script, { mode: 0o755 })
    }
  }
}

/**
 * Puts the shim folder first on a local POSIX terminal's PATH and writes the shims in the
 * background, once per run; until they exist the agent's own binary is found as before.
 */
export function prependTerminalAgentShimDir(
  env: Record<string, string>,
  userDataPath: string,
  cliLauncher: string | null
): void {
  delete env[TERMINAL_AGENT_SHIM_DIR_ENV]
  delete env[TERMINAL_AGENT_EXEC_ENV]
  if (process.platform === 'win32' || !cliLauncher) {
    return
  }
  const dir = join(userDataPath, DIR)
  const key = `${dir}\0${cliLauncher}`
  if (writtenFor !== key) {
    writtenFor = key
    void writeShims(dir, terminalAgentShimScript(cliLauncher)).catch((error: unknown) => {
      console.warn('[mcp-servers] could not write the terminal agent shims', error)
      // The next terminal tries again.
      if (writtenFor === key) {
        writtenFor = null
      }
    })
  }
  env[TERMINAL_AGENT_SHIM_DIR_ENV] = dir
  const rest = (env.PATH ?? '').split(':').filter((entry) => entry.length > 0 && entry !== dir)
  env.PATH = [dir, ...rest].join(':')
}
