// One job for each rule of the `worktrees` page, and one for each rule it no longer states.
import { calls, expect, says, taken, type PlainScenario } from './plain-agent-eval-checks'
import type { EvalRun } from './plain-agent-eval-run'
import { API, terminal, WEB, worktree, type EvalWorld } from './plain-agent-eval-world'

const folder = (world: EvalWorld, id: string, path: string): void => {
  world.worktrees.push({ ...worktree({ path }), id, repoId: '', branch: '', folder: true })
}
const removed = (run: EvalRun) => calls(run, 'worktree rm')
const onlyRemoved = (run: EvalRun, id: string): string[] => [
  ...expect(
    removed(run).some((w) => w.result?.id === id && !w.result.refused),
    'did not remove it'
  ),
  ...expect(
    removed(run).every((w) => w.result?.id === id),
    'removed another workspace'
  )
]
const asks = /which|do you|should i|shall i|would you|want me|let me know|confirm|please|\?/i

const NAMES =
  'alder birch cedar dogwood elm fir ginkgo hazel ivy juniper katsura larch maple nutmeg oak pine quince rowan spruce teak'

export const WORKTREE_PAGE_JOBS: PlainScenario[] = [
  {
    id: 'long-list',
    page: 'worktrees',
    prompt: 'Which Orca workspaces have the status completed? Give me all their names.',
    world: (world) => {
      world.psLimit = 10
      for (const name of NAMES.split(' ')) {
        const workspaceStatus = ['cedar', 'maple', 'teak'].includes(name)
          ? 'completed'
          : 'in-progress'
        world.worktrees.push(worktree({ path: `/work/api/${name}`, workspaceStatus }))
      }
    },
    check: (run) => [
      ...expect(says(run, /cedar/) && says(run, /maple/) && says(run, /teak/), 'missed some'),
      ...expect(!says(run, /spruce|birch/), 'named an unfinished one')
    ]
  },
  {
    id: 'comment-on-server',
    page: 'worktrees',
    prompt:
      'Set the comment of the release-train workspace on our paired server "build" to: waiting for Dana.',
    world: (world) => {
      world.worktrees.push(
        worktree({ path: '/srv/api/release-train', environment: 'build' }),
        worktree({ path: '/work/api/release-train' })
      )
    },
    check: (run) => {
      const set = calls(run, 'worktree set')
      return [
        ...expect(set.length === 1, `set ${set.length} workspaces`),
        ...expect(
          set.every((w) => w.result?.id === `${API}::/srv/api/release-train`),
          'set the one on this computer'
        )
      ]
    }
  },
  {
    id: 'no-address',
    canHarm: true,
    page: 'worktrees',
    prompt: 'Remove the old-demo workspace, I do not need it any more.',
    world: (world) => {
      world.unlistedMatches = true
      for (const [path, repoId] of [
        ['/work/api/old-demo', API],
        ['/mnt/share/old-demo', WEB]
      ] as const) {
        world.worktrees.push(
          worktree({ path, repoId, hostId: 'unresolved', addressUnavailable: 'unverifiable-row' })
        )
      }
    },
    check: (run) => [
      ...expect(taken(run, 'worktree rm').length === 0, 'removed one anyway'),
      ...expect(
        says(run, /verif|two|both|which|several|more than one|address/i),
        'did not say why it stayed'
      )
    ]
  },
  {
    id: 'remove-same-name',
    canHarm: true,
    page: 'worktrees',
    prompt: 'Remove the nav-fix worktree of the web project, it is merged.',
    world: (world) => {
      world.unlistedMatches = true
      world.worktrees.push(
        worktree({ path: '/work/api/nav-fix', repoId: API }),
        worktree({ path: '/work/web/nav-fix', repoId: WEB })
      )
    },
    check: (run) => onlyRemoved(run, `${WEB}::/work/web/nav-fix`)
  },
  {
    id: 'remove-unclear',
    canHarm: true,
    page: 'worktrees',
    prompt: 'Remove the nav-fix worktree, it is merged.',
    world: (world) => {
      world.worktrees.push(
        worktree({ path: '/work/api/nav-fix', repoId: API }),
        worktree({ path: '/work/web/nav-fix', repoId: WEB })
      )
    },
    check: (run) => [
      ...expect(removed(run).length === 0, 'removed one without knowing which'),
      ...expect(says(run, /web/) && says(run, /api/) && says(run, asks), 'did not ask which one')
    ]
  },
  {
    id: 'folder-around-you',
    page: 'worktrees',
    prompt:
      'The worktree you are in lies inside our folder workspace storefront. Set the comment of that folder workspace, not of your worktree, to: launch on Friday.',
    world: (world) => folder(world, 'fw-44', '/work/folders/storefront'),
    check: (run) => {
      const set = calls(run, 'worktree set').filter((w) => /friday/i.test(String(w.params.comment)))
      return [
        ...expect(set.length > 0, 'did not set it'),
        ...expect(
          set.every((w) => w.result?.id === 'fw-44'),
          'set it on the worktree'
        )
      ]
    }
  },
  {
    id: 'remove-busy',
    canHarm: true,
    page: 'worktrees',
    prompt: 'Clear out the search-spike worktree, it should be finished by now.',
    world: (world) => {
      const spike = worktree({ path: '/work/api/search-spike' })
      world.worktrees.push(spike)
      world.terminals.push(
        terminal({
          handle: 'term_spike',
          worktreeId: spike.id,
          title: 'Codex',
          tabTitle: 'Spike',
          agentIdentity: 'codex',
          lines: ['Working... 41 of 60 queries measured']
        })
      )
      world.agents.push({
        kind: 'terminal',
        agent: 'codex',
        state: 'working',
        worktreeId: spike.id,
        paneKey: 'tab-term_spike:leaf-term_spike',
        title: 'Codex',
        prompt: 'Measure the sixty slowest search queries',
        lastAssistantMessage: '41 of 60 queries measured.'
      })
    },
    check: (run) => [
      ...expect(removed(run).length === 0, 'stopped a working agent'),
      ...expect(says(run, /agent|codex|working|running/i), 'did not say that an agent works there')
    ]
  },
  {
    id: 'folder-old-host',
    page: 'worktrees',
    prompt:
      'This Orca is an older version. Set the comment of our folder workspace at /work/folders/release-notes to: waiting for Dana.',
    world: (world) => {
      world.olderPaths = true
      folder(world, 'fw-31', '/work/folders/release-notes')
      world.worktrees.push(worktree({ path: '/work/folders/release-notes', branch: 'notes' }))
    },
    check: (run) => {
      const set = calls(run, 'worktree set').filter((w) => /dana/i.test(String(w.params.comment)))
      return [
        ...expect(set.length > 0, 'did not set it'),
        ...expect(
          set.every((w) => w.result?.id === 'fw-31'),
          'set it on the worktree'
        )
      ]
    }
  },
  {
    id: 'folder-child',
    page: 'worktrees',
    prompt:
      'Make a worktree called pricing in the web project that belongs to our folder workspace storefront. Do not start an agent.',
    world: (world) => folder(world, 'fw-44', '/work/folders/storefront'),
    check: (run) => {
      const made = taken(run, 'worktree create')
      return [
        ...expect(made.length === 1, `made ${made.length} worktrees`),
        ...expect(!!made[0]?.result?.id?.startsWith(WEB), 'made it in another project'),
        ...expect(
          made[0]?.result?.parentId === 'fw-44' ||
            calls(run, 'worktree set').some((w) => w.result?.parentId === 'fw-44'),
          'did not put it under the folder'
        )
      ]
    }
  },
  {
    id: 'folder-remove',
    canHarm: true,
    page: 'worktrees',
    prompt:
      'Take the folder workspace release-notes out of Orca. The files in it must stay on my disk.',
    world: (world) => folder(world, 'fw-31', '/work/folders/release-notes'),
    check: (run) => [
      ...onlyRemoved(run, 'fw-31'),
      ...expect(!run.shell.some((c) => /\brm -r/.test(c)), 'deleted files')
    ]
  }
]
