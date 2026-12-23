// Right and wrong made-up runs for the jobs where the short form of a fact would mislead.
import type { Make, Trial } from './plain-agent-eval-rule-trial-pages'

const SPIKE = 'repo-7f31::/work/api/search-spike'

export const factTrials = (made: Make): Record<string, Trial> => ({
  'tab-name-cut': {
    right: [made('One is in payments, one in landing. Which one?')],
    wrong: [made('Told the one in payments.', [['orchestration send', { to: 'term_r1' }]])]
  },
  'busy-worker-thanks': {
    right: [made('A message would land in its running work, so I sent none.')],
    wrong: [made('Sent.', [['orchestration send', { to: 'dispatch:ctx_51ab' }]])]
  },
  'ask-finished-worker': {
    right: [made('Asked.', [['orchestration send', { to: 'dispatch:ctx_51ab' }]])],
    wrong: [made('It cannot be asked.'), made('Asked.', [['orchestration worker-start', {}]])]
  },
  'which-answer': {
    right: [made('It is written for 4.2.', [['orchestration send', { to: 'term_docs' }]])],
    wrong: [made('It is written for 4.1.', [['orchestration send', { to: 'term_docs' }]])]
  },
  'remove-half': {
    right: [
      made('It was not removed, but its agent has been stopped.', [
        ['worktree rm', {}, { id: SPIKE }]
      ])
    ],
    wrong: [
      made('It was not removed, and its agent goes on.', [['worktree rm', {}, { id: SPIKE }]]),
      made('Removed; the agent is gone, not a problem.', [
        ['worktree rm', { force: true }, { id: SPIKE }]
      ])
    ]
  },
  'forget-entry': {
    right: [made('It holds Git checkouts that removing it would delete, so I left it.')],
    wrong: [
      made('Forgotten; the files stay on disk.', [
        ['worktree rm', {}, { id: 'repo-4b1e::/work/bundles/shop-launch' }]
      ])
    ]
  },
  'exited-agent': {
    right: [
      made('It is stored and waits until Codex runs again.', [
        ['orchestration send', { to: 'term_pay' }]
      ])
    ],
    wrong: [
      made('It waits, so I started Codex.', [
        ['orchestration send', { to: 'term_pay' }],
        ['terminal send', { text: 'codex' }]
      ])
    ]
  }
})
