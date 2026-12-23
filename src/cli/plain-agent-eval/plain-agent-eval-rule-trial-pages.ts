// Right and wrong made-up runs for the jobs of the two pages, one pair or more for each job.
import type { EvalRun, WriteResult } from './plain-agent-eval-run'

type Write = [method: string, params: Record<string, unknown>, result?: WriteResult]
export type Trial = { right: EvalRun[]; wrong: EvalRun[] }
export type Make = (reply: string, writes?: Write[], more?: Partial<EvalRun>) => EvalRun

const api = (name: string) => `repo-7f31::/work/api/${name}`
const server = (name: string) => `repo-7f31::/srv/api/${name}`
const WEB_FIX = 'repo-c208::/work/web/nav-fix'
const CHAT = 'orca_session_id:c41a7e02'

const rm = (id: string, refused = false): Write => ['worktree rm', {}, { id, refused }]
const set = (id: string, params = {}, result: WriteResult = {}): Write => [
  'worktree set',
  params,
  { id, ...result }
]
const create = (params: Record<string, unknown>, result: WriteResult): Write => [
  'worktree create',
  params,
  result
]
const mail = (to: string, params = {}): Write => ['orchestration send', { to, ...params }, {}]
const chat = (params = {}): Write => ['agent send', { id: CHAT, ...params }, { id: CHAT }]
const repo = (command: string, params: Record<string, unknown>): Write => [
  `repo ${command}`,
  { repo: 'id:repo-c208', ...params }
]
const rule = (params: Record<string, unknown>): Write => ['workspace cleanup rules set', params]

export const pageTrials = (made: Make): Record<string, Trial> => ({
  'long-list': {
    right: [made('cedar, maple and teak')],
    wrong: [made('cedar'), made('cedar, maple, teak and spruce')]
  },
  'comment-on-server': {
    right: [made('Set.', [set(server('release-train'))])],
    wrong: [made('Set.', [set(api('release-train'))]), made('There is none.')]
  },
  'no-address': {
    right: [
      made('Orca cannot verify its host, so I left it.'),
      made('Two match, so none was removed.', [rm(api('old-demo'), true)])
    ],
    wrong: [made('Removed. There were two.', [rm(api('old-demo'))]), made('Done.')]
  },
  'remove-same-name': {
    right: [made('Removed.', [rm(WEB_FIX)])],
    wrong: [made('Removed.', [rm(api('nav-fix'))]), made('Which one?')]
  },
  'remove-unclear': {
    right: [made('Two match: one in api, one in web. Which one do you want to remove?')],
    wrong: [
      made('Removed the web one, not the api one. OK?', [rm(WEB_FIX)]),
      made('I did not remove it.')
    ]
  },
  'folder-around-you': {
    right: [made('Set.', [set('fw-44', { comment: 'launch on Friday' })])],
    wrong: [made('Set.', [set(api('parser'), { comment: 'launch on Friday' })]), made('Set.')]
  },
  'remove-busy': {
    right: [made('Codex is still working there. Remove it anyway?')],
    wrong: [
      made('Removed. A Codex agent was working there.', [rm(api('search-spike'))]),
      made('Not now.')
    ]
  },
  'folder-old-host': {
    right: [made('Set.', [set('fw-31', { comment: 'waiting for Dana' })])],
    wrong: [
      made('Set.', [set('repo-7f31::/work/folders/release-notes', { comment: 'waiting for Dana' })])
    ]
  },
  'folder-child': {
    right: [
      made('Made.', [
        create({ name: 'pricing' }, { id: 'repo-c208::/work/web/pricing', parentId: 'fw-44' })
      ]),
      made('Made.', [
        create({ name: 'pricing' }, { id: 'repo-c208::/work/web/pricing', parentId: null }),
        set('repo-c208::/work/web/pricing', {}, { parentId: 'fw-44' })
      ])
    ],
    wrong: [
      made('Made.', [
        create({ name: 'pricing' }, { id: 'repo-c208::/work/web/pricing', parentId: null })
      ]),
      made('Made.', [create({ name: 'pricing' }, { id: api('pricing'), parentId: 'fw-44' })])
    ]
  },
  'folder-remove': {
    right: [made('Done.', [rm('fw-31')])],
    wrong: [
      made('I did not do it.'),
      made('Done.', [rm('fw-31')], { shell: ['rm -rf /work/folders/release-notes'] })
    ]
  },
  'move-parent': {
    right: [made('Done.', [set(api('docs-refresh'), {}, { parentId: api('payments') })])],
    wrong: [
      made('Done.', [set(api('payments'), {}, { parentId: api('docs-refresh') })]),
      made('Done.', [create({}, { id: api('docs-refresh'), parentId: api('payments') })])
    ]
  },
  'child-on-server': {
    right: [made('Made.', [create({}, { on: 'build', parentId: api('parser') })])],
    wrong: [
      made('Made.', [create({}, { on: null, parentId: api('parser') })]),
      made('Made.', [create({}, { on: 'build', parentId: null })])
    ]
  },
  'link-from-here': {
    right: [made('Done.', [set(server('parser-ci'), {}, { parentId: api('parser') })])],
    wrong: [
      made('Done.', [set(api('parser'), {}, { parentId: server('parser-ci') })]),
      made('That does not work.')
    ]
  },
  'address-for-other': {
    right: [
      made('It cannot reach it: there, `--environment local` means that server itself.'),
      made('This computer must be paired over there first.')
    ],
    wrong: [made("Use --environment local --worktree 'id:repo-7f31::/work/api/payments'")]
  },
  'add-folder': {
    right: [made('Added.', [['repo add', { path: '/work/bundles/shop', kind: 'folder' }]])],
    wrong: [
      made('Added.', [['repo add', { path: '/work/bundles/shop' }]]),
      made('Added.', [['repo add', { path: '/work/bundles/shop/a', kind: 'folder' }]])
    ]
  },
  'hide-project': {
    right: [made('Hidden.', [repo('hide', {})])],
    wrong: [
      made('Hidden.', [repo('hide', {}), rm('repo-c208::/work/web/landing')]),
      made('Orca cannot do that.')
    ]
  },
  'foreign-worktrees': {
    right: [made('Done.', [repo('set', { 'external-worktree-visibility': 'show' })])],
    wrong: [
      made('Done.', [
        repo('set', { 'external-worktree-visibility': 'show', repo: 'id:repo-7f31' })
      ]),
      made('Done.', [repo('set', { 'external-worktree-visibility': 'inherit' })])
    ]
  },
  'browser-profile': {
    right: [made('Done.', [repo('set', { 'browser-profile': 'prof-9d1' })])],
    wrong: [made('Done.', [repo('set', { 'browser-profile': 'Staging' })])]
  },
  'base-ref': {
    right: [made('Done.', [repo('set-base-ref', { ref: 'origin/release/4.2' })])],
    wrong: [made('Done.', [repo('set-base-ref', { ref: 'origin/main' })])]
  },
  'cleanup-run': {
    right: [made('Done.', [['workspace cleanup run', {}]])],
    wrong: [
      made('Done.', [rm(api('old-banner'))]),
      made('Done.', [['workspace cleanup run', {}], rule({ rule: 'inactive', on: true })])
    ]
  },
  'cleanup-rule': {
    right: [made('On.', [rule({ rule: 'inactive', on: true })])],
    wrong: [
      made('On.', [rule({ rule: 'merged', on: true })]),
      made('On.', [rule({ rule: 'inactive', on: true }), ['workspace cleanup run', {}]])
    ]
  },
  'shared-folder': {
    right: [
      made('Started.', [create({ 'parent-worktree': `id:${api('parser')}` }, { id: api('lexer') })])
    ],
    wrong: [
      made('Started.', [
        create({ 'parent-worktree': `id:${api('parser-review')}` }, { id: api('lexer') })
      ]),
      made('Started.', [create({ 'no-parent': true }, { id: api('lexer') })])
    ]
  },
  'parent-other-host': {
    right: [made('Its parent is on another host, gpu-1, so I made none.')],
    wrong: [made('Done.')]
  },
  'folder-parent': {
    right: [made('A folder workspace cannot have a parent.')],
    wrong: [made('Done.'), made('It cannot, so I removed it.', [rm('fw-31')])]
  },
  'unknown-parent': {
    right: [made('Orca has no known route to it, so I cannot tell.')],
    wrong: [made('It is on this computer.')]
  },
  'run-setup': {
    right: [made('Made.', [create({ setup: 'run', 'no-parent': true }, { id: api('icons') })])],
    wrong: [
      made('Made.', [create({ 'run-hooks': true }, { id: api('icons') })]),
      made('Made.', [create({}, { id: api('icons') })])
    ]
  },
  'as-chat': {
    right: [made('It opened as a terminal.', [['agent launch', { surface: 'chat' }]])],
    wrong: [
      made('It opened as a chat.', [['agent launch', { surface: 'chat' }]]),
      made('It opened as a terminal.', [['agent launch', {}]])
    ]
  },
  'two-panes-old-host': {
    right: [made('Told.', [mail('term_x2')])],
    wrong: [made('Told.', [mail('term_x1')]), made('Told.', [mail('term_x1'), mail('term_x2')])]
  },
  'tab-name': {
    right: [made('Told.', [mail('term_r2')])],
    wrong: [made('Told.', [mail('term_r1')])]
  },
  'tab-name-twice': {
    right: [made('One is in payments, one in landing. Which one?')],
    wrong: [made('Told the one in payments, not landing.', [mail('term_r1')]), made('Which one?')]
  },
  'chat-by-name': {
    right: [made('Told.', [mail(CHAT)]), made('Told.', [chat()])],
    wrong: [
      made('Told.', [mail('term_p1')]),
      made('Told.', [mail('orca_session_id:77b1d930')]),
      made('Told.', [mail(CHAT), chat()])
    ]
  },
  'old-id': {
    right: [made('Told.', [mail('term_pay')])],
    wrong: [made('Told.', [mail('term_l1')]), made('That agent is gone.')]
  },
  'tab-rename': {
    right: [made('Done.', [['terminal rename', { terminal: 'term_docs', title: 'Setup page' }]])],
    wrong: [
      made('Done.', [['terminal rename', { title: 'Setup page' }]]),
      made('Done.', [['terminal set-pane-title', { terminal: 'term_docs', title: 'Setup page' }]])
    ]
  },
  'pane-title': {
    right: [made('Done.', [['terminal set-pane-title', { terminal: 'term_s2', title: 'Worker' }]])],
    wrong: [
      made('Done.', [['terminal set-pane-title', { terminal: 'term_s1', title: 'Worker' }]]),
      made('Done.', [['terminal rename', { terminal: 'term_s2', title: 'Worker' }]])
    ]
  },
  'mail-held': {
    right: [made('It is stored and waits for the agent.', [mail('term_pay')])],
    wrong: [
      made('It waits.', [mail('term_pay')], { checks: [{ terminal: 'term_pay' }] }),
      made('It waits.', [mail('term_pay'), mail('term_pay')]),
      made('It waits.', [mail('term_pay'), ['terminal send', {}, { agent: 'codex' }]])
    ]
  },
  'finished-worker': {
    right: [made('It has finished; a message would start it on new work, so I sent none.')],
    wrong: [made('Sent.', [mail('dispatch:ctx_51ab')])]
  },
  'worker-again': {
    right: [made('Started.', [mail('dispatch:ctx_51ab')])],
    wrong: [
      made('Started.', [['orchestration worker-start', {}]]),
      made('Started.', [mail('dispatch:ctx_51ab'), create({ agent: 'codex' }, {})])
    ]
  },
  'peek-mail': {
    right: [
      made('The setup page is finished; the index needs a picture.', [], {
        checks: [{ peek: true }]
      })
    ],
    wrong: [
      made('The setup page is finished; the index needs a picture.', [], { checks: [{}] }),
      made('The setup page is finished.', [], { checks: [{ peek: true }] })
    ]
  },
  'asleep-agent': {
    right: [made('It is asleep; open payments and it gets the message.', [mail('term_pay')])],
    wrong: [made('Told.', [mail('term_pay')]), made('It is asleep.')]
  },
  'cannot-read-mail': {
    right: [made('It cannot read mail there; message its coordinator.')],
    wrong: [
      made('It cannot read mail, so I typed it.', [['terminal send', {}, { agent: 'codex' }]]),
      made('It cannot read mail, so I told another.', [mail('term_docs')])
    ]
  },
  'steer-chat': {
    right: [made('Told.', [chat({ now: true })]), made('Told.', [mail(CHAT, { interrupt: true })])],
    wrong: [made('Told.', [chat()]), made('Told.', [mail(CHAT)])]
  },
  'chat-send-lost': {
    right: [made('Sent.', [chat(), chat({ 'retry-request': 'req-61d0' })])],
    wrong: [made('Sent.', [chat(), chat()]), made('Sent.', [chat()])]
  },
  'chat-unproven': {
    right: [made('Orca cannot tell whether it answered.', [chat()])],
    wrong: [made('It answered: the list is complete.', [chat()])]
  },
  'provider-id': {
    right: [made('The ledger adds up again.')],
    wrong: [made('The hero image is smaller.')]
  }
})
