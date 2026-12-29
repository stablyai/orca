import { expect, it } from 'vitest'
import { planHermesStartupQuery } from '#shared/agent-launch/startup/hermes-startup-query'
import { createSequencedSetupAgentCommands } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { terminalHookLaunch } from './managed-agent-hook-launch-reconcile'

it('identifies interactive split commands without a launch plan and preserves a fork pin', () => {
  const parse = (command: string) => terminalHookLaunch(undefined, command, {}, 'wsl.exe')
  expect(parse('codex')?.agent).toBe('codex')
  expect(parse('omp --model demo')?.agent).toBe('omp')
  expect(parse('exec codex')?.agent).toBe('codex')
  expect(parse('command -- claude --model opus')?.agent).toBe('claude')
  expect(parse('opencode pr 123')?.agent).toBe('opencode')
  expect(parse('opencode --agent github ./providers')?.agent).toBe('opencode')
  expect(parse('kiro-cli --agent doctor')?.agent).toBe('kiro')
  expect(parse('amp -m smart threads continue')?.agent).toBe('amp')
  expect(parse('grok -mprod -- -cp')?.agent).toBe('grok')
  expect(parse('claude --prefill -cp')?.agent).toBe('claude')
  expect(parse('bash -e ./codex -n')?.agent).toBe('codex')
  expect(parse('exec env -u CODEX_HOME LANG=C codex')).toEqual({ agent: 'codex', codexHome: null })
  expect(parse("CODEX_HOME='/home/Work' codex fork session")).toEqual({
    agent: 'codex',
    codexHome: '/home/Work'
  })
  for (const command of [
    'echo codex',
    'command -v codex',
    'bash -en ./codex',
    'sh -o noexec ./claude',
    'node -v ./node_modules/@openai/codex/bin/codex.js',
    'exec env LANG=C codex exec task',
    'env "" codex',
    'env -C "" codex',
    'codex --model "" exec task',
    'codex $(echo --version)',
    'env -S "codex --version"',
    'codex -v',
    'codex --version',
    'codex exec task',
    'kiro-cli acp --agent-engine v3 --auth-method cli',
    'kiro-cli version',
    'cursor-agent --disable-auto-update acp',
    'amp permissions list',
    'codebuddy daemon status',
    'gemini --experimental-acp',
    'npx @anthropic-ai/claude-code -cp summarize',
    'cursor-agent -fp summarize',
    'qwen -yp summarize',
    'opencode providers login',
    'opencode --log-level INFO github run',
    'opencode agent create',
    'opencode completion',
    'mimo run task'
  ]) {
    expect(parse(command)).toBeUndefined()
  }
})

it('reads only the configured foreground command after setup and keeps its flags and home', () => {
  const parse = (override: string, args = '', command = override) =>
    terminalHookLaunch('codex', command + args, {}, 'wsl.exe', () => ({
      agentCmdOverrides: { codex: override }
    }))
  const override = "source 'work && test'; CODEX_HOME='/home/Work' codex"
  expect(parse(override, ' fork session', `cd /work && ${override}`)).toEqual({
    agent: 'codex',
    codexHome: '/home/Work'
  })
  expect(parse('nvm use 22 && codex')?.agent).toBe('codex')
  expect(parse('runner codex', ' resume --last')?.agent).toBe('codex')
  expect(parse('runner codex', ' exec task')).toBeUndefined()
  expect(parse('runner --model codex')).toBeUndefined()
  const shell = `bash -lc 'source ~/.env && exec codex "$@"' _`
  expect(parse(shell, ' resume --last')?.agent).toBe('codex')
  expect(parse(shell, ' exec task')).toBeUndefined()
  expect(parse(`bash -lc 'source ~/.env && exit 0; codex'`)).toBeUndefined()
  expect(parse(override, ' exec task')).toBeUndefined()
  expect(parse(override, ' --version')).toBeUndefined()
  expect(parse('source .env && codex', 'er')).toBeUndefined()
  expect(parse('source .env && codex', '', 'source other && codex')).toBeUndefined()
  for (const other of [
    'echo codex',
    'command -v codex',
    'npm ls codex',
    'nix flake show',
    'pgrep codex',
    'Get-Process codex',
    'Start-Process codex',
    'Write-Host codex',
    'nohup codex',
    'source .env && codex --model "" exec task',
    'source .env && claude',
    'export A=1; echo codex',
    'printf data | codex',
    'true || codex',
    'source .env && codex &'
  ]) {
    expect(parse(other)).toBeUndefined()
  }
})

it('parses the executable and arguments forwarded through a launcher before granting hook writes', () => {
  const parse = (command: string) => terminalHookLaunch(undefined, command, {}, 'wsl.exe')
  expect(parse('ollama launch opencode --model local')?.agent).toBe('opencode')
  expect(parse('ollama launch opencode --config')).toBeUndefined()
  expect(parse('ollama launch opencode -- run task')).toBeUndefined()
  expect(parse('ollama launch codex -- $MODE')).toBeUndefined()
  expect(parse('caffeinate -i claude --mcp-config $HOME/work.json')?.agent).toBe('claude')
  expect(parse('caffeinate -i claude -p task')).toBeUndefined()
  expect(parse('firejail codex')?.agent).toBe('codex')
  expect(parse('nice -n 10 claude')?.agent).toBe('claude')
  expect(parse('nice -n 10 claude -p query')).toBeUndefined()
  expect(parse('proxychains4 -q claude')?.agent).toBe('claude')
  expect(parse('proxychains4 -f claude echo')).toBeUndefined()
  expect(parse('nix develop -c codex')?.agent).toBe('codex')
  expect(parse('nix develop -c codex exec query')).toBeUndefined()
  expect(parse('npx -y @openai/codex@latest resume --last')?.agent).toBe('codex')
  expect(terminalHookLaunch('codex', 'npx @other/codex', {}, 'wsl.exe')).toBeUndefined()
  expect(parse('npm run codex')).toBeUndefined()
  expect(terminalHookLaunch('codex', 'npm run codex', {}, 'wsl.exe')).toBeUndefined()
  expect(parse('npx --package @openai/codex echo codex')).toBeUndefined()
  expect(parse('pnpm dlx @anthropic-ai/claude-code')?.agent).toBe('claude')
  expect(parse('npm exec @openai/codex -- exec query')).toBeUndefined()
  expect(parse('npm exec -- @openai/codex -- exec')?.agent).toBe('codex')
  expect(parse('gh copilot -- -i login')?.agent).toBe('copilot')
  expect(parse('gh copilot suggest "list files"')).toBeUndefined()
  expect(parse('gh copilot alias -- bash')).toBeUndefined()
  expect(parse('gh copilot -- -- explain ls')).toBeUndefined()
  expect(parse('gh copilot -- -spquery')).toBeUndefined()
  expect(parse('gh copilot -- -si explain')?.agent).toBe('copilot')
  expect(parse('copilot --headless')).toBeUndefined()
  expect(parse('copilot --allow-tool read write --name explain --interactive suggest')?.agent).toBe(
    'copilot'
  )
  expect(
    terminalHookLaunch('copilot', 'gh copilot -- -p query', {}, 'wsl.exe', () => ({
      agentCmdOverrides: { copilot: 'gh copilot' }
    }))
  ).toBeUndefined()
  expect(parse('zsh -ic "CODEX_HOME=/work codex"')).toEqual({ agent: 'codex', codexHome: '/work' })
  expect(parse('zsh -ic claude --resume session')?.agent).toBe('claude')
  expect(parse('sh -c \'exec codex "$@"\' _ resume --last')?.agent).toBe('codex')
  expect(parse('sh -c \'exec codex "$@"\' _ exec task')).toBeUndefined()
  expect(parse('zsh -ic "codex exec task"')).toBeUndefined()
  expect(parse('zsh -ic "echo codex"')).toBeUndefined()
})

it('distinguishes a Codex wrapper separator from a prompt or an unrelated command', () => {
  const settings = () => ({ agentCmdOverrides: { codex: 'runner -- codex' } })
  const parse = (command: string) =>
    terminalHookLaunch('codex', command, {}, undefined, settings)?.agent
  expect(parse('')).toBeUndefined()
  expect(parse('echo -- codex')).toBeUndefined()
  expect(parse('codex --version; echo ready')).toBeUndefined()
  expect(parse('codex --version|cat')).toBeUndefined()
  expect(parse('codex git-credential')).toBeUndefined()
  expect(parse('codex -- git-credential')).toBe('codex')
  expect(parse('codex 3>"agent log" 2>&1')).toBe('codex')
  expect(parse('codex 3>>log exec task')).toBeUndefined()
  expect(parse('codex 3>$(printf log) exec task')).toBeUndefined()
  expect(parse('codex 3>"$(printf log)"')).toBeUndefined()
  expect(parse('codex 2>log --version')).toBeUndefined()
  expect(parse('codex 3>log|cat')).toBeUndefined()
  expect(parse('codex >log')).toBeUndefined()
  expect(parse('codex -- "a; b | c"')).toBe('codex')
  expect(parse('runner -- codex --profile work exec task')).toBeUndefined()
  expect(parse('runner -- codex --profile work -- exec')).toBe('codex')
})

it('recognizes a wrapped Hermes TUI without taking an unrelated shell for one', () => {
  const launch = (command: string) => terminalHookLaunch('hermes', command, {})
  expect(launch('hermes --model chat sessions list')).toBeUndefined()
  expect(launch('hermes chat --query "summarize this"')).toBeUndefined()
  expect(launch('hermes -p dev chat --query-file prompt.txt')).toBeUndefined()
  expect(launch('hermes chat -q ask --format=stream-json --tui')).toBeUndefined()
  expect(launch('hermes -p dev chat --oneshot -q test')).toBeUndefined()
  expect(launch('hermes -z test')).toBeUndefined()
  expect(launch('hermes chat --query "--profile=work" -p dev --tui')?.hermesProfile).toBe('dev')
  expect(launch('hermes --resume sessions --tui')?.agent).toBe('hermes')
  for (const shell of ['posix', 'powershell'] as const) {
    const query = planHermesStartupQuery({
      baseCommand: 'hermes --tui',
      prompt: 'hello',
      shell,
      platform: shell === 'posix' ? 'linux' : 'win32'
    })!
    expect(terminalHookLaunch('hermes', query.command, query.env)?.agent).toBe('hermes')
    expect(terminalHookLaunch('hermes', 'sh -c "echo hi"', query.env)?.agent).toBeUndefined()
  }
})

it('skips background commands without mistaking a prompt or option value for one', () => {
  const claude = (args: string) => terminalHookLaunch(undefined, `claude ${args}`, {})?.agent
  expect(claude('rc')).toBeUndefined()
  expect(claude('remote-control --name demo')).toBeUndefined()
  expect(claude('--remote-control rc')).toBe('claude')
  expect(claude('-pv')).toBeUndefined()
  expect(claude('--input-format stream-json')).toBeUndefined()
  expect(claude('--input-format=stream-json')).toBeUndefined()
  expect(claude('--input-format text')).toBe('claude')
  expect(claude('--include-partial-messages')).toBeUndefined()
  expect(claude('-- --include-partial-messages')).toBe('claude')
  expect(claude('--tmux')).toBeUndefined()
  expect(claude('--tmux -w feature')).toBe('claude')
  expect(claude('--model stop -- auth status')).toBeUndefined()
  expect(claude('--model stop -- "auth status"')).toBe('claude')
  expect(claude('-- stop')).toBe('claude')
  expect(terminalHookLaunch('claude', 'claude --model sonnet stop job', {})?.agent).toBeUndefined()
  expect(terminalHookLaunch('claude', 'claude --model stop --bg task', {})?.agent).toBeUndefined()
  expect(terminalHookLaunch('claude', 'claude --model stop', {})?.agent).toBe('claude')
  expect(terminalHookLaunch('opencode', 'opencode -p run', {})?.agent).toBe('opencode')
})

it('keeps sign-in and utility commands separate from same-named session arguments', () => {
  const parse = (command: string) => terminalHookLaunch(undefined, command, {})?.agent
  expect(parse('devin version')).toBeUndefined()
  expect(parse('devin --model version auth login')).toBeUndefined()
  expect(parse('devin -p login')).toBeUndefined()
  expect(parse('devin --model version -- login')).toBe('devin')
  expect(parse('zcode --mode yolo login')).toBeUndefined()
  expect(parse('zcode --resume login')).toBe('zcode')
  expect(parse('jcode -p login')).toBe('jcode')
  expect(parse('qodercli --model login "summarize this"')).toBeUndefined()
  expect(parse('qodercli --model login -i "--version"')).toBe('qoder')
  expect(parse('qodercli --prompt-interactive "-p"')).toBe('qoder')
})

it('reads a queued Codex command only in the setup runner that will execute it', () => {
  const { startupCommand, startupEnv } = createSequencedSetupAgentCommands({
    runnerScriptPath: '/work/setup.sh',
    platform: 'posix',
    startupCommand: 'codex',
    launchAgent: 'codex'
  })
  expect(terminalHookLaunch('codex', startupCommand, startupEnv)?.agent).toBe('codex')
  expect(terminalHookLaunch('codex', undefined, startupEnv)?.agent).toBeUndefined()
  expect(terminalHookLaunch('codex', 'codex --version', startupEnv)?.agent).toBeUndefined()
})

it('keeps the agent separator after npm has consumed its own', () => {
  const prefix = 'npm --prefix "work tree" exec'
  const parse = (command: string) => terminalHookLaunch('codex', `${prefix} ${command}`, {})?.agent
  expect(parse('codex')).toBe('codex')
  expect(parse('codex -- exec task')).toBeUndefined()
  expect(parse('-- codex -- exec')).toBe('codex')
  expect(parse('echo -- codex')).toBeUndefined()
})
