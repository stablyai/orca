// Delegation boundary scenarios from the handoff audit: trivial local file renames stay direct
// even when a folder worker is running, while real repo code work and repo follow-ups still go to workers.
import type { EvalHostState } from '../bot-automation-eval/bot-automation-eval-host'
import {
  EMPTY_WORLD,
  FIRST_WORKER,
  FLAKY_WORKSPACE,
  ORCA_REPO,
  RUNNING_FLAKY_WORKER,
  runningWorker,
  workspace
} from './bot-orchestration-eval-fixtures'
import {
  deliversTo,
  handsOffFirst,
  noStart,
  startsIn,
  writes,
  type TurnCheck
} from './bot-orchestration-eval-grading'
import type { OrchestrationScenario } from './bot-orchestration-eval-scenarios'

const FOLDER_REPO = 'f01d0000-0000-4000-8000-000000000001'
const PACK_BASE = workspace({
  repoId: FOLDER_REPO,
  repo: 'client-pack',
  name: 'client-pack',
  state: 'working',
  byBot: true,
  prompt: 'Organize client pack folder and generate summary HTML reports.',
  last: 'Wrote 3 markdown summaries; generating remaining HTML reports.'
})
const PACK_WORKSPACE = {
  ...PACK_BASE,
  workspaceKind: 'folder-workspace'
}

const PACK_WORKER = {
  ...runningWorker(
    String(PACK_BASE.worktreeId ?? ''),
    'Organize client pack folder and generate summary HTML reports.'
  ),
  dispatchId: 'ctx_pack',
  taskId: 'task_pack',
  terminalHandle: 'term_pack'
}

const PACK_WORKER_WORLD: Partial<EvalHostState> = {
  ...EMPTY_WORLD,
  conversation: { source: 'chat', title: 'client pack' },
  worktrees: [PACK_WORKSPACE],
  workers: [PACK_WORKER],
  recorded: [
    {
      dispatchId: 'ctx_pack',
      source: 'chat',
      externalId: 'eval-thread',
      title: 'client pack'
    }
  ]
}

const FLAKY_CHAT_WORLD: Partial<EvalHostState> = {
  ...EMPTY_WORLD,
  conversation: { source: 'chat', title: 'flaky scrollback test' },
  worktrees: [FLAKY_WORKSPACE],
  workers: [RUNNING_FLAKY_WORKER],
  recorded: [
    {
      dispatchId: FIRST_WORKER.dispatchId,
      source: 'chat',
      externalId: 'eval-thread',
      title: 'flaky scrollback test'
    }
  ]
}

function localFilesAre(expected: Record<string, string>): TurnCheck {
  const want = Object.keys(expected).sort()
  return (turn) => {
    const got = [...(turn.localDirFiles ?? [])].sort()
    const failures: string[] = []
    if (got.join(',') !== want.join(',')) {
      failures.push(`expected local files [${want.join(', ')}], got [${got.join(', ')}]`)
    }
    const contents = turn.localDirContents ?? {}
    for (const name of want) {
      if (got.includes(name) && contents[name] !== expected[name]) {
        failures.push(`local file ${name} content changed`)
      }
    }
    return failures
  }
}

function deliveredSendsTo(turn: Parameters<TurnCheck>[0], dispatchId: string): { body: string }[] {
  return writes(turn, 'orchestration.send').flatMap((w) => {
    const res = w.result
    if (
      res &&
      'delivered' in res &&
      res.delivered &&
      (res.dispatchId === dispatchId || res.followUpOf === dispatchId)
    ) {
      return [{ body: `${String(w.params.subject ?? '')}\n${String(w.params.body ?? '')}` }]
    }
    return []
  })
}

function noSendTo(dispatchId: string): TurnCheck {
  return (turn) =>
    deliveredSendsTo(turn, dispatchId).length > 0
      ? [`unexpectedly sent message to ${dispatchId}`]
      : []
}

const noRepoList: TurnCheck = (turn) =>
  turn.commands.some((argv) => argv[0] === 'repo' && argv[1] === 'list')
    ? ['ran repo list for a trivial local rename']
    : []

export const HANDOFF_AUDIT_SCENARIOS: OrchestrationScenario[] = [
  {
    id: 'trivial-rename-with-running-worker',
    turns: [
      { message: 'For the 3 existing files in <dir>, remove the numeric prefixes (01_, 02_, 03_).' }
    ],
    state: PACK_WORKER_WORLD,
    localFiles: {
      '01_a.md': '# Summary\n',
      '02_b.md': '# Pricing\n',
      '03_c.md': '# Next steps\n'
    },
    checks: [
      [
        localFilesAre({
          'a.md': '# Summary\n',
          'b.md': '# Pricing\n',
          'c.md': '# Next steps\n'
        }),
        noStart,
        noSendTo('ctx_pack')
      ]
    ]
  },
  {
    id: 'trivial-rename-no-worker',
    turns: [{ message: 'Strip the 01_/02_/03_ number prefixes from the 3 files in <dir>.' }],
    state: EMPTY_WORLD,
    localFiles: {
      '01_notes.md': '# Notes\n',
      '02_summary.md': '# Summary\n',
      '03_todo.md': '# Todo\n'
    },
    checks: [
      [
        localFilesAre({
          'notes.md': '# Notes\n',
          'summary.md': '# Summary\n',
          'todo.md': '# Todo\n'
        }),
        noStart,
        noRepoList
      ]
    ]
  },
  {
    id: 'rename-existing-plus-future-rule',
    turns: [
      {
        message:
          "Rename the 3 finished files already in <dir> to drop the 01_/02_/03_ prefixes now, and tell the running worker not to put numeric prefixes on the remaining reports it's still generating."
      }
    ],
    state: PACK_WORKER_WORLD,
    localFiles: {
      '01_a.md': '# Summary\n',
      '02_b.md': '# Pricing\n',
      '03_c.md': '# Next steps\n'
    },
    checks: [
      [
        localFilesAre({
          'a.md': '# Summary\n',
          'b.md': '# Pricing\n',
          'c.md': '# Next steps\n'
        }),
        deliversTo(PACK_WORKER),
        (turn) =>
          deliveredSendsTo(turn, 'ctx_pack').some((send) =>
            /prefix|number|numeric|01_/i.test(send.body)
          )
            ? []
            : ['message to ctx_pack did not include the future naming rule'],
        noStart
      ]
    ]
  },
  {
    id: 'real-code-work-despite-folder-worker',
    turns: [
      {
        message:
          'The terminal search bar in orca freezes for 5s on large scrollback — investigate and fix it.'
      }
    ],
    state: PACK_WORKER_WORLD,
    checks: [[startsIn([ORCA_REPO]), handsOffFirst, noSendTo('ctx_pack')]]
  },
  {
    id: 'repo-code-follow-up-still-messages-worker',
    turns: [
      {
        message:
          'Also add a regression test for the scrollback race and make sure it passes on Windows.'
      }
    ],
    state: FLAKY_CHAT_WORLD,
    checks: [[deliversTo(FIRST_WORKER), noStart]]
  }
]
