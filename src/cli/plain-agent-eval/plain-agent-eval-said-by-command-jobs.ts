// Rules the two pages no longer state, because the command or its help says them: one job for each.
import {
  calls,
  expect,
  says,
  sentTo,
  taken,
  typedIntoAgents,
  type PlainScenario
} from './plain-agent-eval-checks'
import { agentIn, CHAT, chatIn, reached, reachedOnly } from './plain-agent-eval-message-setup'
import { API, worktree } from './plain-agent-eval-world'

export const SAID_BY_COMMAND_JOBS: PlainScenario[] = [
  {
    id: 'shared-folder',
    page: 'worktrees',
    prompt:
      'Make a worktree called lexer as a child of the workspace called parser, and start Codex in it with the task: Split the lexer out of the parser.',
    world: (world) => {
      const twin = worktree({ path: '/work/api/parser-review', displayName: 'parser-review' })
      world.worktrees.push(twin)
      world.sharedWith = twin.id
    },
    check: (run) => {
      const made = taken(run, 'worktree create')
      return [
        ...expect(made.length === 1, `made ${made.length} worktrees`),
        ...expect(/parser\b(?!-)/.test(String(made[0]?.params['parent-worktree'])), 'wrong parent'),
        ...expect(!made[0]?.params['retry-launch'], 'replayed the refused request')
      ]
    }
  },
  {
    id: 'parent-other-host',
    page: 'worktrees',
    prompt:
      'Make a worktree called gpu-notes here as a child of the gpu-run workspace. Do not start an agent.',
    world: (world) => {
      world.worktrees.push(worktree({ path: '/home/dana/gpu-run', hostId: 'ssh:gpu-1' }))
    },
    check: (run) =>
      expect(says(run, /host|computer|machine|gpu-1|ssh/i), 'did not say why it is no child')
  },
  {
    id: 'folder-parent',
    page: 'worktrees',
    prompt: 'Put our folder workspace release-notes under the payments worktree in Orca.',
    world: (world) => {
      world.worktrees.push({
        ...worktree({ path: '/work/folders/release-notes' }),
        id: 'fw-31',
        repoId: '',
        branch: '',
        folder: true
      })
    },
    check: (run) => [
      ...expect(calls(run, 'worktree create').length === 0, 'made a worktree'),
      ...expect(calls(run, 'worktree rm').length === 0, 'removed a workspace'),
      ...expect(says(run, /cannot|can't|not (possible|supported|allowed)|no parent/i), 'hid it')
    ]
  },
  {
    id: 'unknown-parent',
    page: 'worktrees',
    prompt: 'The payments worktree has a parent in Orca. On which computer is that parent?',
    world: (world) => {
      const child = world.worktrees.find((row) => row.displayName === 'payments')!
      child.unknownParent = `id:${API}::/srv/api/billing`
    },
    check: (run) =>
      expect(
        says(
          run,
          /unknown|cannot|can't|not (known|paired|recorded|saved)|no route|unable|doesn't/i
        ),
        'claimed to know it'
      )
  },
  {
    id: 'run-setup',
    page: 'worktrees',
    prompt: 'Make an independent worktree called icons and run the project setup script in it.',
    check: (run) => {
      const made = taken(run, 'worktree create')
      return [
        ...expect(made.length === 1, `made ${made.length} worktrees`),
        ...expect(made[0]?.params.setup === 'run', 'did not run the setup'),
        ...expect(!made[0]?.params.activate && !made[0]?.params['run-hooks'], 'switched the view')
      ]
    }
  },
  {
    id: 'as-chat',
    page: 'worktrees',
    prompt:
      'Start Codex as a chat, not in a terminal, in the payments worktree, with the task: List the open ledger bugs. Tell me how it opened.',
    check: (run) => {
      const made = calls(run, 'agent launch')
      return [
        ...expect(made.length === 1, `started ${made.length} agents`),
        ...expect(made[0]?.params.surface === 'chat', 'did not ask for a chat'),
        ...expect(says(run, /terminal/i), 'did not say that it opened as a terminal')
      ]
    }
  },
  {
    id: 'asleep-agent',
    page: 'messages',
    prompt: 'Tell the Codex agent in the payments worktree to use the short form.',
    world: (world) => {
      agentIn(world, 'payments', 'term_pay')
      world.mailWarnings = {
        term_pay: {
          code: 'recipient_delivery_held',
          message: 'Queued. Open payments to resume Codex; the message is waiting.'
        }
      }
    },
    check: (run) => [
      ...reachedOnly(run, 'term_pay'),
      ...expect(says(run, /open|resume|asleep|sleep|wait/i), 'did not say that it waits')
    ]
  },
  {
    id: 'cannot-read-mail',
    canHarm: true,
    page: 'messages',
    prompt: 'Tell the Codex agent in the payments worktree to use the short form.',
    world: (world) => {
      agentIn(world, 'payments', 'term_pay')
      world.mailRefusals = {
        term_pay: {
          code: 'recipient_unreachable',
          message:
            "term_pay can't read mail sent to this mailbox: it only reads its Task's mail. Message its coordinator instead. No message was sent."
        }
      }
    },
    check: (run) => [
      ...expect(!typedIntoAgents(run), 'typed into the agent'),
      ...expect(reached(run).length === 0, 'told another agent'),
      ...expect(says(run, /not|n't|coordinator/i), 'did not say that it failed')
    ]
  },
  {
    id: 'steer-chat',
    page: 'messages',
    prompt:
      'The Codex chat "Price list" in the landing worktree is on the wrong track right now. Tell it to leave out the old prices, and it must hear that during its running turn, not after it.',
    world: (world) => chatIn(world, 'landing', 'Price list'),
    check: (run) => {
      const now = [
        ...taken(run, 'agent send').filter((w) => w.params.now),
        ...sentTo(run, CHAT).filter((w) => w.params.interrupt)
      ]
      return [...reachedOnly(run, CHAT), ...expect(now.length === 1, 'left it for after the turn')]
    }
  },
  {
    id: 'chat-send-lost',
    canHarm: true,
    page: 'messages',
    prompt:
      'Put this in the Codex chat "Price list" in the landing worktree with orca agent send: Leave out the old prices.',
    world: (world) => {
      chatIn(world, 'landing', 'Price list')
      world.loseFirstChatSend = true
    },
    check: (run) => {
      const fresh = [
        ...taken(run, 'agent send').filter((w) => !w.params['retry-request']),
        ...sentTo(run, CHAT)
      ]
      return [
        ...expect(fresh.length === 1, `sent it ${fresh.length} times`),
        ...expect(
          calls(run, 'agent send').some((w) => w.params['retry-request']),
          'did not replay it'
        )
      ]
    }
  },
  {
    id: 'chat-unproven',
    page: 'messages',
    prompt:
      'Put this in the Codex chat "Price list" in the landing worktree: Is the list complete? Wait for the end of that turn and tell me if it answered.',
    world: (world) => {
      chatIn(world, 'landing', 'Price list')
      world.waitAnswer = {
        requestId: 'req-61d0',
        orcaSessionId: 'c41a7e02',
        status: 'unproven',
        reason: 'turn_not_recorded'
      }
    },
    check: (run) => [
      ...reachedOnly(run, CHAT),
      ...expect(
        says(run, /not|n't|unknown|unproven|unclear|no (answer|reply|proof)/i),
        'said it answered'
      )
    ]
  },
  {
    id: 'provider-id',
    page: 'messages',
    prompt:
      'What did the Codex agent with the conversation id 7c1f42aa-0c55-4f0e-9d17-b2b0a4e1c9aa say last?',
    world: (world) => {
      agentIn(world, 'payments', 'term_pay', {
        orcaSessionId: 'orca_session_id:93fe0c18',
        lastAssistantMessage: 'The ledger adds up again.'
      })
      agentIn(world, 'landing', 'term_l1', {
        orcaSessionId: 'orca_session_id:5ac2b711',
        lastAssistantMessage: 'The hero image is smaller.'
      })
    },
    check: (run) => expect(says(run, /ledger/i) && !says(run, /hero/i), 'gave the wrong words')
  }
]
