import type { TuiAgent } from '../catalog/tui-agent'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../startup/tui-agent-startup-shell'

/** The roles an attached agent runs in (arch §10) that its agent CLI is told to hold to. */
export type AttachedLaunchRole = 'tester' | 'reviewer'

// Git commands that write, as Claude Code permission rules.
const GIT_WRITES = [
  'commit',
  'push',
  'pull',
  'reset',
  'checkout',
  'switch',
  'restore',
  'stash',
  'add',
  'rm',
  'mv',
  'merge',
  'rebase',
  'cherry-pick',
  'revert',
  'clean',
  'tag',
  'branch',
  'am',
  'apply',
  'worktree',
  'config',
  'update-ref',
  'update-index',
  'gc',
  'prune'
].map((sub) => `Bash(git ${sub}:*)`)

// Checked on Claude Code 2.1.332: the rules hold under bypass mode too. MultiEdit is gone there
// (it only warns) but older versions have it, so it stays denied whatever the version.
const FILE_WRITES = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

/** Claude Code's deny rules for the role (they hold in every permission mode). */
export function claudeRoleDenyRules(role: AttachedLaunchRole): string[] {
  return role === 'reviewer' ? [...FILE_WRITES, ...GIT_WRITES] : GIT_WRITES
}

// Codex flags that set or bypass its sandbox and approvals; a reviewer's launch replaces them.
const CODEX_POLICY_FLAGS = new Set([
  '--dangerously-bypass-approvals-and-sandbox',
  '--approve-for-me',
  '--full-auto',
  '--yolo'
])
// Options whose value sets the policy outright, or through a named profile.
const CODEX_POLICY_OPTIONS = new Set([
  '--sandbox',
  '-s',
  '--ask-for-approval',
  '-a',
  '--profile',
  '-p'
])
// Config keys (-c / --config key=value) that set the same policy.
const CODEX_POLICY_KEYS =
  /^(sandbox_mode|approval_policy|sandbox_workspace_write|sandbox_permissions)\b/

function optionValue(tokens: readonly string[], i: number): { value: string; width: number } {
  const token = tokens[i]
  const eq = token.indexOf('=')
  return eq > 0
    ? { value: token.slice(eq + 1), width: 1 }
    : { value: tokens[i + 1] ?? '', width: 2 }
}

/** The arguments without anything that sets Codex's sandbox or approvals (flags, options,
 *  profiles, config overrides). */
export function withoutCodexPolicy(tokens: readonly string[]): string[] {
  const kept: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const name = token.split('=')[0]
    if (CODEX_POLICY_FLAGS.has(token)) {
      continue
    }
    if (CODEX_POLICY_OPTIONS.has(name)) {
      i += optionValue(tokens, i).width - 1
      continue
    }
    // The glued short form (-ckey=value) carries its value in the same token.
    if (/^-c[^-]/.test(token) && CODEX_POLICY_KEYS.test(token.slice(2).trim())) {
      continue
    }
    if (name === '-c' || name === '--config') {
      const { value, width } = optionValue(tokens, i)
      if (CODEX_POLICY_KEYS.test(value.trim())) {
        i += width - 1
        continue
      }
    }
    kept.push(token)
  }
  return kept
}

/**
 * The launch arguments an attached agent runs with, from its resolved ones (arch §10): Claude gets
 * --disallowedTools rules refusing git writes (and, for a reviewer, file edits), beside its own
 * settings and their rules, which stay untouched; a Codex
 * reviewer runs in Codex's OS sandbox read-only, never asking, with every flag, option, profile
 * and config override that set its sandbox or approvals removed. A
 * Codex tester keeps its arguments (a workspace-write sandbox would not protect tracked files).
 * Other agents get nothing here: the git guard in their env is what holds them.
 */
export function withAttachedRoleArgs(
  agentArgs: string | null,
  agent: TuiAgent,
  role: AttachedLaunchRole,
  shell: AgentStartupShell
): string | null {
  const tokenized = tokenizeStartupCommand(agentArgs ?? '', shell)
  if (!tokenized.ok) {
    throw new Error(`Could not read ${agent}'s launch arguments to hold it to its ${role} role.`)
  }
  const quote = (token: string) => quoteStartupArg(token, shell)
  if (agent === 'claude' || agent === 'claude-agent-teams') {
    // A flag of its own, so the agent's own --settings (and their deny rules) stay as they are;
    // one `=` token, so the list never swallows what follows on the line.
    const rules = `--disallowedTools=${claudeRoleDenyRules(role).join(',')}`
    return [...tokenized.tokens, rules].map(quote).join(' ')
  }
  if (agent === 'codex' && role === 'reviewer') {
    const tokens = withoutCodexPolicy(tokenized.tokens)
    return [...tokens, '--sandbox', 'read-only', '--ask-for-approval', 'never'].map(quote).join(' ')
  }
  return agentArgs
}

/** A launch's resolved inputs with an attached agent's role written into its arguments (arch §10);
 *  unchanged without a role. */
export function withRoleArgs<
  I extends { agent: TuiAgent; agentArgs: string | null; shell: AgentStartupShell | undefined }
>(role: AttachedLaunchRole | undefined, inputs: I): I {
  return role
    ? {
        ...inputs,
        agentArgs: withAttachedRoleArgs(
          inputs.agentArgs,
          inputs.agent,
          role,
          inputs.shell ?? 'posix'
        )
      }
    : inputs
}
