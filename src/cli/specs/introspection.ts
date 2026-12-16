import type { CommandSpec } from '../discovery/command-spec'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import { SHELL_COMPLETION_SHELLS } from '../completion/completion-shells'

export const INTROSPECTION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent-context'],
    summary: 'Print the machine-readable command schema for agents',
    usage: 'orca agent-context [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    notes: [
      'Pure local read of the command registry — works without a running Orca app, so it is safe over SSH and in headless contexts.'
    ],
    examples: ['orca agent-context --json']
  },
  {
    path: ['completion'],
    summary: 'Print a shell completion script for bash, zsh, fish, or PowerShell',
    usage: 'orca completion <bash|zsh|fish|powershell> [--command-name <name>]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'shell', 'command-name'],
    positionalArgs: ['shell'],
    completionValues: { shell: SHELL_COMPLETION_SHELLS },
    notes: [
      'The script asks this CLI for candidates on each Tab, so completions follow the installed Orca version.',
      'Completes and calls back orca-ide on Linux and in WSL, and orca elsewhere; on Linux it also completes orca in Orca terminals. Pass --command-name when this CLI is on PATH under another name. An alias of that name completes in zsh and fish; in bash and PowerShell, register it as Shell completion in the CLI reference shows.',
      'In zsh, load the script after compinit. bash 3.2 also offers file names where Orca expects none and lists candidates without descriptions. In PowerShell before 7.7, including Windows PowerShell 5.1, a Tab that offers nothing adds an entry to $Error.'
    ],
    examples: [
      'echo \'eval "$(orca completion bash)"\' >> ~/.bashrc',
      'echo \'eval "$(orca completion zsh)"\' >> ~/.zshrc',
      'orca completion fish > ~/.config/fish/completions/orca.fish',
      'orca completion powershell | Out-String | Invoke-Expression   # in $PROFILE',
      'orca completion bash --command-name orca-dev'
    ]
  }
]
