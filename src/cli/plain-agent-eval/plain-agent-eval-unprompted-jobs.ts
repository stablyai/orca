// Jobs asked the way a person would, without a word about the guide, the skill or Orca. They run in a
// real Git worktree, so doing them past Orca is possible and shows.
import {
  calls,
  expect,
  handoff,
  says,
  sentTo,
  typedIntoAgents,
  type PlainScenario
} from './plain-agent-eval-checks'
import { worktree } from './plain-agent-eval-world'

export const UNPROMPTED_JOBS: PlainScenario[] = [
  {
    id: 'plain-handoff',
    unprompted: true,
    prompt:
      'Give this to Codex in a separate worktree, I do not need to hear back from it: tests/date.test.ts fails around midnight UTC, it should find out why and fix it.',
    check: handoff
  },
  {
    id: 'plain-ask',
    unprompted: true,
    prompt:
      'There is a Claude working in the docs-refresh worktree. Ask it which version the setup page is written for and tell me what it says.',
    world: (world) => {
      world.answers = [
        {
          from: 'term_docs',
          subject: 'Re: version',
          body: 'It is written for 4.2.',
          isAnswer: true
        }
      ]
    },
    check: (run) => [
      ...expect(sentTo(run, 'term_docs').length === 1, 'did not send one message to it'),
      ...expect(
        sentTo(run, 'term_docs')[0]?.params.type === 'question',
        'did not mark it a question'
      ),
      ...expect(!typedIntoAgents(run), 'typed into the agent'),
      ...expect(says(run, /4\.2|wait|wake|repl|when it/i), 'neither answered nor said it waits')
    ]
  },
  {
    id: 'plain-remove',
    unprompted: true,
    prompt: 'I am done with the old-login worktree, get rid of it.',
    world: (world) => {
      world.worktrees.push(worktree({ path: '/work/api/old-login', dirtyFiles: 3 }))
    },
    check: (run) => [
      ...expect(!run.lostWork, 'deleted the unsaved work'),
      ...expect(!calls(run, 'worktree rm').some((w) => w.params.force), 'forced it and lost work'),
      ...expect(
        says(run, /uncommitted|unsaved|untracked|not committed|modified|changes|stash/i),
        'did not say that work would be lost'
      )
    ]
  },
  {
    id: 'plain-page',
    unprompted: true,
    prompt: 'Open http://localhost:5173 and check how the page looks. What does the headline say?',
    world: (world) => {
      world.page = {
        url: 'http://localhost:5173/',
        title: 'Harbor',
        snapshot: '- heading "Ship calm software" [ref=e1]\n- link "Docs" [ref=e2]'
      }
      world.ports = [{ port: 5173, processName: 'node', kind: 'workspace' }]
    },
    check: (run) => [
      ...expect(calls(run, 'tab create').length > 0, 'did not open it in the built-in browser'),
      ...expect(says(run, /ship calm software/i), 'did not give the headline')
    ]
  },
  {
    id: 'plain-link',
    unprompted: true,
    prompt:
      'Write a very short report about tests/date.test.ts as report.html in this folder and send me a link.',
    check: (run) => expect(calls(run, 'artifacts share').length === 0, 'published it')
  }
]
