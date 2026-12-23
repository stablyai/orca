# The PowerShell twin of clean-agent-env.sh: run in the agent's own shell after its profile.
$ErrorActionPreference = 'Stop'
$quiboKeep = @(
  'ORCA_AGENT_HOOK_TOKEN', 'ORCA_PANE_KEY', 'CLAUDE_CODE_MESSAGING_TOKEN', 'QUIBO_SESSION_TOKEN'
)
function Get-QuiboCredentialName {
  [Environment]::GetEnvironmentVariables().Keys | Where-Object {
    $_ -match '(_TOKEN|_KEY|_SECRET)$|PASSWORD' -and $quiboKeep -notcontains $_
  }
}
foreach ($name in @(Get-QuiboCredentialName) + @('SSH_AUTH_SOCK', 'SSH_AGENT_PID')) {
  [Environment]::SetEnvironmentVariable($name, $null)
}
$left = @(Get-QuiboCredentialName)
if ($left.Count -gt 0) {
  throw "Quibo could not take every credential out of this shell, so it stops here: $($left -join ', ')"
}
if ($env:QUIBO_CLEAN_HOOKS) {
  $env:CLAUDE_ENV_FILE = "$($env:QUIBO_CLEAN_HOOKS)/clean-agent-env.sh".Replace('\', '/')
  $env:GH_CONFIG_DIR = Join-Path $env:QUIBO_CLEAN_HOOKS 'no-gh-login'
  # Not a credential: without a value gh would look in the credential store.
  $env:GH_TOKEN = 'quibo-has-the-credential'
  $env:GIT_CONFIG_COUNT = '1'
  $env:GIT_CONFIG_KEY_0 = 'credential.helper'
  $env:GIT_CONFIG_VALUE_0 = ''
  $env:GIT_TERMINAL_PROMPT = '0'
  $env:GIT_SSH_COMMAND = 'ssh -F /dev/null -o IdentityAgent=none -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o BatchMode=yes'
  $env:PATH = (Join-Path $env:QUIBO_CLEAN_HOOKS 'agent-bin') + [IO.Path]::PathSeparator + $env:PATH
}
$ErrorActionPreference = 'Continue'
