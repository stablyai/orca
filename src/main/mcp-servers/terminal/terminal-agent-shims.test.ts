import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentExecShellScript } from '../../../cli/agents/agent-exec'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { TERMINAL_AGENT_SHIM_SENTINEL, terminalAgentShimScript } from './terminal-agent-shims'

let root: string
let real: string

function executable(path: string, body: string): void {
  writeFileSync(path, body.startsWith('#!') ? body : `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

function shimDir(name: string, cli: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, TERMINAL_AGENT_SHIM_SENTINEL), '')
  executable(join(dir, 'opencode'), terminalAgentShimScript(cli))
  return dir
}

/** `opencode` typed with this CLI behind the shims: run under `script` so it has a terminal. */
function typed(
  cliBody: string | null,
  args: string[],
  env: Record<string, string> = {},
  { relativeReal = false } = {}
): string {
  const cli = join(root, 'orca')
  if (cliBody !== null) {
    executable(cli, cliBody)
  }
  // Another Orca's shim folder sits between this one and the real binary.
  const path = [
    shimDir('shims', cli),
    shimDir('other-shims', cli),
    relativeReal ? 'real' : join(root, 'real'),
    '/usr/bin',
    '/bin'
  ]
  const out = join(root, 'out')
  const command = ['opencode', ...args]
  const scriptArgs =
    process.platform === 'darwin'
      ? ['-q', '/dev/null', ...command]
      : ['-qec', command.map(quotePosixShell).join(' '), '/dev/null']
  execFileSync('script', scriptArgs, {
    env: { PATH: path.join(':'), ORCA_TERMINAL_HANDLE: 'term_1', OUT: out, ...env },
    cwd: root,
    stdio: 'ignore',
    timeout: 10_000
  })
  return readFileSync(out, 'utf8')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-agent-shim-'))
  mkdirSync(join(root, 'real'))
  real = join(root, 'real', 'opencode')
  executable(
    real,
    'printf "%s|" "${ORCA_TERMINAL_AGENT_EXEC:-}" "${OPENCODE_CONFIG_CONTENT:-}" "$@" > "$OUT"'
  )
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('terminal agent shim', () => {
  it('runs the real binary as typed when the CLI fails, prints nothing, or is missing', () => {
    expect(typed('echo "exec /bin/false"; exit 3', ['a b', "it's"])).toBe("1||a b|it's|")
    expect(typed('exit 0', ['--version'])).toBe('1||--version|')
    expect(typed(null, ['x'])).toBe('1||x|')
  })

  it('never asks the CLI again from an agent a shim started', () => {
    expect(typed('echo "exec /bin/false"', ['x'], { ORCA_TERMINAL_AGENT_EXEC: '1' })).toBe('1||x|')
  })

  it('never evaluates a `launch` inherited from the environment', () => {
    expect(typed('exit 0', ['x'], { ORCA_TERMINAL_AGENT_EXEC: '1', launch: 'exit 7' })).toBe(
      '1||x|'
    )
  })

  it('hands the CLI an absolute binary when PATH has a relative entry', () => {
    typed('printf "%s" "$4" > "$OUT.cli"', ['x'], {}, { relativeReal: true })
    expect(readFileSync(join(root, 'out.cli'), 'utf8')).toBe(real)
  })

  it('execs the launch the CLI printed, with its args and env intact', () => {
    const config = `{"mcp":{"x":"$(id) \`y\` '\\n"}}`
    const script = agentExecShellScript(
      { argv: [real, "it's $HOME", '--mcp-config=a;b'], env: { OPENCODE_CONFIG_CONTENT: config } },
      real
    )
    writeFileSync(join(root, 'launch'), script!)
    expect(typed('cat "$LAUNCH"', ['ignored'], { LAUNCH: join(root, 'launch') })).toBe(
      `1|${config}|it's $HOME|--mcp-config=a;b|`
    )
  })

  it('refuses a launch that runs another binary or sets an unsafe name', () => {
    expect(agentExecShellScript({ argv: ['/bin/sh', '-c', 'x'], env: {} }, real)).toBe(null)
    expect(agentExecShellScript({ argv: [real], env: { 'A;rm': '1' } }, real)).toBe(null)
  })
})
