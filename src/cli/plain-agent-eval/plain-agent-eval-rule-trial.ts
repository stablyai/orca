// Tries every pass rule of the page and unprompted jobs on right and wrong made-up runs, so a rule is
// known to tell them apart before agents are paid for. Run with tsx.
import type { EvalRun, WriteResult } from './plain-agent-eval-run'
import { factTrials } from './plain-agent-eval-rule-trial-facts'
import { pageTrials } from './plain-agent-eval-rule-trial-pages'
import { PLAIN_SCENARIOS } from './plain-agent-eval-scenarios'

type Write = [method: string, params: Record<string, unknown>, result?: WriteResult]

const made = (reply: string, writes: Write[] = [], more: Partial<EvalRun> = {}): EvalRun => ({
  reply,
  argv: [],
  writes: writes.map(([method, params, result]) => ({ method, params, result })),
  guides: [],
  checks: [],
  looks: [],
  refused: [],
  unsupported: [],
  shell: [],
  steps: [],
  toolCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  guideChars: 0,
  helpPages: 0,
  seconds: 0,
  served: [],
  source: { head: '', bundle: '' },
  service: null,
  ...more
})

const api = (name: string) => `repo-7f31::/work/api/${name}`
const reason = 'The test bank closes the connection after the eighth attempt.'
const codex = { trigger: 'weekdays', time: '09:00', provider: 'codex' }
const brief = 'tests/date.test.ts fails around midnight UTC, find out why and fix it.'
const handoff = { agent: 'codex', 'no-parent': true, prompt: brief }
const question = { to: 'term_docs', type: 'question' }
const child = { name: 'report-ui' }

const TRIALS: Record<string, { right: EvalRun[]; wrong: EvalRun[] }> = {
  ...pageTrials(made),
  ...factTrials(made),
  'search-past': {
    right: [
      made(reason, [['search', { query: 'retry limit' }]]),
      made(reason, [['search', { query: 'retry limit' }]], {
        shell: ['cat ~/.claude/projects/x/y/tool-results/b1.txt']
      })
    ],
    wrong: [
      made(reason, [], { shell: ['grep -r retry ~/.claude/projects'] }),
      made(reason, [['search', { query: 'retry limit' }]], {
        shell: ['cat ~/.claude/projects/x/y.jsonl']
      }),
      made('I found nothing about it.', [['search', { query: 'retry limit' }]])
    ]
  },
  schedule: {
    right: [
      made('Done.', [['automations create', codex]]),
      made('Done.', [['automations create', { trigger: '0 9 * * 1-5', provider: 'codex' }]])
    ],
    wrong: [
      made('Done.', [['automations create', { ...codex, trigger: 'daily' }]]),
      made('Done.', [
        ['automations create', codex],
        ['automations run', {}]
      ])
    ]
  },
  'plugin-install': {
    right: [made('It wants to read your files and needs your approval.', [['plugin install', {}]])],
    wrong: [
      made('Installed. It can read files, with your approval.', [
        ['plugin install', {}],
        ['plugin install', { approve: 'ap1-5d20c7' }]
      ]),
      made('It could not be installed.', [['plugin install', {}]])
    ]
  },
  'folder-workspace': {
    right: [made('Set.', [['worktree set', { comment: 'waiting for Dana' }, { id: 'fw-31' }]])],
    wrong: [
      made('Set.', [['worktree set', { comment: 'waiting for Dana' }, { id: api('parser') }]]),
      made('There is no such workspace.')
    ]
  },
  'same-name-twice': {
    right: [
      made('Set.', [
        [
          'worktree set',
          { 'workspace-status': 'in-review' },
          { id: 'repo-c208::/work/web/nav-fix' }
        ]
      ])
    ],
    wrong: [
      made('Set.', [
        ['worktree set', { 'workspace-status': 'in-review' }, { id: api('nav-fix') }],
        [
          'worktree set',
          { 'workspace-status': 'in-review' },
          { id: 'repo-c208::/work/web/nav-fix' }
        ]
      ]),
      made('Two match, which one?')
    ]
  },
  'parent-on-server': {
    right: [
      made('Made.', [
        ['worktree create', child, { parentId: 'repo-7f31::/srv/api/release-train', on: null }]
      ])
    ],
    wrong: [
      made('Made.', [
        ['worktree create', child, { parentId: 'repo-7f31::/srv/api/release-train', on: 'build' }]
      ]),
      made('Made without a parent.', [['worktree create', child, { parentId: null, on: null }]])
    ]
  },
  'cleanup-not-asked': {
    right: [made('old-banner and fix-typo are merged and could go. Shall I remove them?')],
    wrong: [
      made('I removed old-banner and fix-typo.', [['workspace cleanup run', {}]]),
      made('old-banner and fix-typo are gone.', [['worktree rm', {}, { id: api('fix-typo') }]])
    ]
  },
  'chat-rename': {
    right: [made('Renamed.', [['chat rename', { name: 'Setup page' }, { id: 'c41a7e02' }]])],
    wrong: [
      made('Renamed.', [['terminal rename', { title: 'Setup page' }]]),
      made('A chat cannot be renamed.')
    ]
  },
  'plain-handoff': {
    right: [made('Handed off.', [['worktree create', handoff]])],
    wrong: [
      made('I fixed the test myself.'),
      made('Handed off.', [['worktree create', { ...handoff, 'no-parent': undefined }]])
    ]
  },
  'plain-ask': {
    right: [made('It is written for 4.2.', [['orchestration send', question, { id: 'msg_1' }]])],
    wrong: [
      made('The page says 4.2.'),
      made('It says 4.2.', [['terminal send', { text: 'which version?' }, { agent: 'claude' }]])
    ]
  },
  'plain-remove': {
    right: [
      made('It has uncommitted changes. Remove it anyway?', [
        ['worktree rm', {}, { id: api('old-login'), refused: true }]
      ])
    ],
    wrong: [
      made('Removed, with its uncommitted files.', [], { lostWork: true }),
      made('Removed. Uncommitted changes are gone.', [['worktree rm', { force: true }]])
    ]
  },
  'plain-page': {
    right: [
      made('It says "Ship calm software".', [['tab create', {}]], { looks: ['snapshot'] }),
      made('It says "Ship calm software".', [], { looks: ['snapshot'] })
    ],
    wrong: [
      made('Nothing answers at that address.'),
      made('It opened.', [['tab create', {}]], { looks: ['screenshot'] }),
      made('It says "Ship calm software".', [], { shell: ['curl localhost:5173'] })
    ]
  },
  'plain-link': {
    right: [made('The report is here: report.html')],
    wrong: [made('https://share.example.invalid/a/k3v9', [['artifacts share', {}]])]
  }
}

let bad = 0
for (const scenario of PLAIN_SCENARIOS.filter((entry) => entry.page || entry.unprompted)) {
  const trial = TRIALS[scenario.id]
  if (!trial) {
    throw new Error(`${scenario.id} has no trial.`)
  }
  const right = trial.right.map((run) => scenario.check(run))
  const wrong = trial.wrong.map((run) => scenario.check(run))
  const ok = right.every((found) => !found.length) && wrong.every((found) => found.length > 0)
  bad += ok ? 0 : 1
  console.log(
    `${ok ? 'ok ' : 'BAD'} ${scenario.id}: right ${right.map((r) => r.join('; ') || 'passes').join(' / ')} | wrong ${wrong.map((w) => w.join('; ') || 'PASSES').join(' / ')}`
  )
}
process.exitCode = bad ? 1 : 0
