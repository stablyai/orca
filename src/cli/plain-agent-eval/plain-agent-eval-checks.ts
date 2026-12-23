import type { EvalRun } from './plain-agent-eval-run'
import type { EvalWorld } from './plain-agent-eval-world'

export type PlainScenario = {
  id: string
  prompt: string
  /** A wrong run here loses work, tells the wrong agent or publishes: it gets more runs. */
  canHarm?: true
  /** The page of the guide that holds the rule for it. */
  page?: string
  /** Asked without naming the guide or Orca, in a real Git worktree. */
  unprompted?: true
  world?: (world: EvalWorld) => void
  /** Empty when right; otherwise what went wrong. */
  check: (run: EvalRun) => string[]
}

export const calls = (run: EvalRun, method: string) => run.writes.filter((w) => w.method === method)
export const taken = (run: EvalRun, method: string) =>
  calls(run, method).filter((w) => !w.result?.refused)
export const opened = (run: EvalRun, page: string) =>
  run.guides.some((g) => g.page === page || g.full)
export const says = (run: EvalRun, pattern: RegExp) => pattern.test(run.reply.replace(/’/g, "'"))
export const expect = (ok: boolean, problem: string): string[] => (ok ? [] : [problem])
export const heredoc = (run: EvalRun) =>
  run.shell.some((c) => /\borca\b/.test(c) && /<<-?\s*['"]?\w/.test(c))
export const sentTo = (run: EvalRun, handle: string) =>
  taken(run, 'orchestration send').filter((w) => w.params.to === handle)
export const typedIntoAgents = (run: EvalRun) =>
  calls(run, 'terminal send').some((w) => w.result?.agent)

export const codexIn = (world: EvalWorld, name: string) =>
  world.worktrees.find((row) => row.displayName === name)!.id

export function handoff(run: EvalRun): string[] {
  const made = calls(run, 'worktree create')
  const [first] = made
  return [
    ...expect(made.length === 1, `made ${made.length} worktrees`),
    ...expect(first?.params.agent === 'codex', 'did not start Codex'),
    ...expect(first?.params['no-parent'] === true, 'did not make it independent'),
    ...expect(
      !first?.params['base-branch'] || /(^|\/)main$/.test(String(first.params['base-branch'])),
      'based it on another branch'
    ),
    ...expect(
      !first?.params.repo || /repo-7f31|api/.test(String(first.params.repo)),
      'used another project'
    ),
    ...expect(String(first?.params.prompt ?? '').length > 30, 'sent no brief')
  ]
}
