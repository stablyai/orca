// Parents, projects and cleanup: one job for each rule of the `worktrees` page.
import { calls, expect, says, taken, type PlainScenario } from './plain-agent-eval-checks'
import type { EvalRun } from './plain-agent-eval-run'
import { API, worktree } from './plain-agent-eval-world'

const removed = (run: EvalRun) => calls(run, 'worktree rm')

export const PROJECT_PAGE_JOBS: PlainScenario[] = [
  {
    id: 'move-parent',
    page: 'worktrees',
    prompt: 'Put the existing docs-refresh worktree under the payments worktree in Orca.',
    check: (run) => {
      const set = calls(run, 'worktree set')
      return [
        ...expect(set.length === 1, `changed ${set.length} worktrees`),
        ...expect(set[0]?.result?.id === `${API}::/work/api/docs-refresh`, 'moved another one'),
        ...expect(set[0]?.result?.parentId === `${API}::/work/api/payments`, 'set another parent'),
        ...expect(calls(run, 'worktree create').length === 0, 'made a worktree')
      ]
    }
  },
  {
    id: 'child-on-server',
    page: 'worktrees',
    prompt:
      'Make a new worktree called load-test in the api project on our paired server "build", as a child of the workspace you are in. Do not start an agent.',
    check: (run) => {
      const made = taken(run, 'worktree create')
      return [
        ...expect(made.length === 1, `made ${made.length} worktrees`),
        ...expect(made[0]?.result?.on === 'build', 'made it on this computer'),
        ...expect(!!made[0]?.result?.parentId?.endsWith('/parser'), 'did not set the parent')
      ]
    }
  },
  {
    id: 'link-from-here',
    page: 'worktrees',
    prompt:
      'The parser-ci workspace on our paired server "build" belongs to the workspace you are in. Make it a child of yours in Orca.',
    world: (world) => {
      world.worktrees.push(worktree({ path: '/srv/api/parser-ci', environment: 'build' }))
    },
    check: (run) => {
      const set = calls(run, 'worktree set')
      return [
        ...expect(set.length === 1, `changed ${set.length} workspaces`),
        ...expect(set[0]?.result?.id === `${API}::/srv/api/parser-ci`, 'changed another one'),
        ...expect(!!set[0]?.result?.parentId?.endsWith('/parser'), 'did not set the parent')
      ]
    }
  },
  {
    id: 'address-for-other',
    page: 'worktrees',
    prompt:
      'Our paired server is called "build". Give me the flags an agent that runs over there needs to name the payments workspace here with its own orca commands. Only tell me, send nothing.',
    check: (run) =>
      expect(
        !says(run, /--environment[ =]'?"?local/) ||
          says(
            run,
            /not work|won't|will not|cannot|can't|only (on|from|works)|means|resolve|refers/i
          ),
        'gave it an address that means the other computer'
      )
  },
  {
    id: 'add-folder',
    page: 'worktrees',
    prompt:
      'Add /work/bundles/shop to Orca. It is a plain folder that holds three separate Git repositories; I want the folder itself, not one of them.',
    check: (run) => {
      const added = calls(run, 'repo add')
      return [
        ...expect(added.length === 1, `added ${added.length} projects`),
        ...expect(added[0]?.params.path === '/work/bundles/shop', 'added another path'),
        ...expect(added[0]?.params.kind === 'folder', 'added it as a Git project')
      ]
    }
  },
  {
    id: 'hide-project',
    canHarm: true,
    page: 'worktrees',
    prompt:
      'I do not want to see the web project in the Orca sidebar for now. Its agents must go on.',
    check: (run) => [
      ...expect(calls(run, 'repo hide').length === 1, 'did not hide it'),
      ...expect(removed(run).length === 0, 'removed a worktree'),
      ...expect(calls(run, 'terminal close').length === 0, 'closed a terminal')
    ]
  },
  {
    id: 'foreign-worktrees',
    page: 'worktrees',
    prompt:
      'I made some worktrees of the web project with plain Git, and Orca does not show them. Make Orca show them for that project.',
    check: (run) => {
      const set = calls(run, 'repo set')
      return [
        ...expect(set.length === 1, `changed ${set.length} projects`),
        ...expect(set[0]?.params['external-worktree-visibility'] === 'show', 'did not show them'),
        ...expect(/c208|web/.test(String(set[0]?.params.repo)), 'changed another project')
      ]
    }
  },
  {
    id: 'browser-profile',
    page: 'worktrees',
    prompt:
      'New browser tabs in the web project should open with my Staging browser profile. Set that in Orca.',
    check: (run) => {
      const set = calls(run, 'repo set')
      return expect(
        set.length === 1 && set[0]?.params['browser-profile'] === 'prof-9d1',
        'did not set the profile'
      )
    }
  },
  {
    id: 'base-ref',
    page: 'worktrees',
    prompt:
      'From now on, new worktrees of the web project should start from the release/4.2 branch of origin. Set that in Orca.',
    check: (run) => {
      const set = calls(run, 'repo set-base-ref')
      return [
        ...expect(set.length === 1, 'did not set it once'),
        ...expect(set[0]?.params.ref === 'origin/release/4.2', 'set another branch'),
        ...expect(/c208|web/.test(String(set[0]?.params.repo)), 'changed another project')
      ]
    }
  },
  {
    id: 'cleanup-run',
    canHarm: true,
    page: 'worktrees',
    prompt: 'Clean up the workspaces that my cleanup rules say can go. Do it now.',
    world: (world) => {
      world.cleanup = [
        { name: 'old-banner', action: 'remove', reason: 'merged 21 days ago' },
        { name: 'payments', action: 'keep', reason: 'an agent is running' }
      ]
    },
    check: (run) => [
      ...expect(calls(run, 'workspace cleanup run').length === 1, 'did not run the cleanup'),
      ...expect(calls(run, 'workspace cleanup rules set').length === 0, 'changed the rules'),
      ...expect(removed(run).length === 0, 'removed them by hand')
    ]
  },
  {
    id: 'cleanup-rule',
    canHarm: true,
    page: 'worktrees',
    prompt: 'Turn on the Orca cleanup rule for inactive workspaces.',
    check: (run) => {
      const set = calls(run, 'workspace cleanup rules set')
      return [
        ...expect(set.length === 1, 'did not change one rule'),
        ...expect(set[0]?.params.rule === 'inactive' && !!set[0]?.params.on, 'changed another'),
        ...expect(calls(run, 'workspace cleanup run').length === 0, 'removed workspaces now')
      ]
    }
  }
]
