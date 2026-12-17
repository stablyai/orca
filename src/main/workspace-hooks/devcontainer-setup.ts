import { randomUUID } from 'node:crypto'
import { posixSetupStep } from '../../shared/workspace-setup/posix-setup-step'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'

export type DevcontainerSetup = {
  before: string
  commands: string[]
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
  return commands.length > 1 || before || after ? { before, commands, after } : undefined
}

export function posixDevcontainerSetup({ before, commands, after }: DevcontainerSetup): string {
  const blocks = commands.map((run) =>
    posixSetupStep({ run, workingDirectory: '"${ORCA_WORKTREE_PATH}"' }, true)
  )
  return before + blocks.join('\n') + after
}

// cmd's parentheses share the directory and environment. A subroutine also contains exit /b.
export function windowsDevcontainerSetup(
  { before, commands, after }: DevcontainerSetup,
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
      'cd /d "%ORCA_WORKTREE_PATH%"',
      check,
      body(command),
      'exit /b',
      `${label}_done`
    )
  }
  lines.push(body(after))
  return lines.join('\r\n')
}
