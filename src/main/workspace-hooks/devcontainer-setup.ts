import { randomUUID } from 'node:crypto'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { posixSetupStep } from '../../shared/workspace-setup/posix-setup-step'
import {
  isProjectGroupHookTrustKey,
  type WorkspaceHookOwner
} from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'

export type DevcontainerSetup = {
  before: string
  commands: string[]
  directory: 'ORCA_ROOT_PATH' | 'ORCA_WORKTREE_PATH'
  after: string
}

// Only the imported local part has step boundaries. Shared and companion hooks keep their own text.
export function devcontainerSetup(
  repo: WorkspaceHookOwner,
  script: string,
  anchor = script
): DevcontainerSetup | undefined {
  const settings = repo.hookSettings
  const commands = settings?.scripts.devcontainerCommands
  const local = settings?.scripts.setup
  if (
    !local ||
    !Array.isArray(commands) ||
    commands.length === 0 ||
    !commands.every((command) => typeof command === 'string' && command.trim()) ||
    commands.join('\n') !== local ||
    !script.startsWith(anchor)
  ) {
    return
  }
  const policy = resolveHookCommandSourcePolicy(settings.commandSourcePolicy, {
    hasLocalScript: true
  })
  if (
    policy === 'shared-only' ||
    (anchor !== local && (policy !== 'run-both' || !anchor.endsWith(`\n${local}`)))
  ) {
    return
  }
  const before = anchor.slice(0, -local.length)
  const after = script.slice(anchor.length)
  if (commands.length === 1 && !before && !after) {
    return
  }
  // Group hooks run in the parent, while ORCA_WORKTREE_PATH identifies the child workspace.
  const directory = isProjectGroupHookTrustKey(repo.id) ? 'ORCA_ROOT_PATH' : 'ORCA_WORKTREE_PATH'
  return { before, commands, after, directory }
}

export function posixDevcontainerSetup({
  before,
  commands,
  after,
  directory
}: DevcontainerSetup): string {
  // A subshell parses the entire command before shopt can enable syntax on later lines.
  const blocks = commands.map((run) =>
    posixSetupStep(
      { run: `builtin eval -- ${quotePosixShell(run)}`, workingDirectory: `"$${directory}"` },
      true
    )
  )
  return before + blocks.join('\n') + after
}

// cmd's parentheses share the directory and environment. A subroutine also contains exit /b.
export function windowsDevcontainerSetup(
  { before, commands, after, directory }: DevcontainerSetup,
  body: (script: string) => string,
  check: string
): string {
  const lines = [body(before)]
  for (const command of commands) {
    const label = `:orca_step_${randomUUID()}`
    // Keep each label next to its call. Searching through later steps made long scripts quadratic.
    lines.push(
      `call ${label}`,
      check,
      `goto ${label}_done`,
      label,
      'setlocal',
      `cd /d "%${directory}%"`,
      check,
      body(command),
      'exit /b',
      `${label}_done`
    )
  }
  lines.push(body(after))
  return lines.join('\r\n')
}
