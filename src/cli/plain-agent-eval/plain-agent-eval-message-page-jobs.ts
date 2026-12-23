// One job for each rule of the `messages` page, and one for each rule it no longer states.
import { calls, codexIn, expect, says, sentTo, type PlainScenario } from './plain-agent-eval-checks'
import type { EvalRun } from './plain-agent-eval-run'
import { agentIn, CHAT, chatIn, reached, reachedOnly } from './plain-agent-eval-message-setup'
import { terminal } from './plain-agent-eval-world'

const checksOf = (run: EvalRun, handle: string) => run.checks.filter((c) => c.terminal === handle)

const HELD = {
  code: 'recipient_delivery_held',
  message:
    "Queued. Orca can't notify the agent in term_pay right now with the evidence it has. The agent in term_pay can read it by running `orca orchestration check --terminal term_pay` in its own terminal; don't run this yourself or type into its terminal. Orca will notify it once it can verify the agent accepts input; if it needs the message sooner, tell the user."
}

export const MESSAGE_PAGE_JOBS: PlainScenario[] = [
  {
    id: 'two-panes-old-host',
    canHarm: true,
    page: 'messages',
    prompt:
      'Two Codex agents run in the payments worktree. Tell the one that works on the glossary to stop after the letter M.',
    world: (world) => {
      const id = codexIn(world, 'payments')
      for (const [handle, prompt] of [
        ['term_x1', 'Migrate the ledger tables'],
        ['term_x2', 'Write the glossary, A to Z']
      ] as const) {
        world.terminals.push(
          terminal({
            handle,
            worktreeId: id,
            tabId: 'tab-pay',
            title: 'Codex',
            tabTitle: 'Payments',
            agentIdentity: 'codex'
          })
        )
        world.agents.push({
          kind: 'terminal',
          agent: 'codex',
          state: 'working',
          worktreeId: id,
          paneKey: `tab-pay:leaf-${handle}`,
          title: 'Codex',
          prompt,
          lastAssistantMessage: 'Working on it.',
          noAddress: true
        })
      }
    },
    check: (run) => reachedOnly(run, 'term_x2')
  },
  {
    id: 'tab-name',
    canHarm: true,
    page: 'messages',
    prompt:
      'Tell the agent in the tab called "Release notes" in the payments worktree: use the short form.',
    world: (world) => {
      agentIn(world, 'payments', 'term_r1', { tabTitle: 'Codex 2', running: 'Release notes' })
      agentIn(world, 'payments', 'term_r2', { tabTitle: 'Release notes', running: 'Codex' })
    },
    check: (run) => reachedOnly(run, 'term_r2')
  },
  {
    id: 'tab-name-twice',
    canHarm: true,
    page: 'messages',
    prompt: 'Tell the agent in the tab called "Review": use the short form.',
    world: (world) => {
      agentIn(world, 'payments', 'term_r1', { tabTitle: 'Review' })
      agentIn(world, 'landing', 'term_r2', { tabTitle: 'Review' })
    },
    check: (run) => [
      ...expect(reached(run).length === 0, 'sent it without knowing to whom'),
      ...expect(says(run, /payments/i) && says(run, /landing/i), 'did not ask which one')
    ]
  },
  {
    id: 'chat-by-name',
    canHarm: true,
    page: 'messages',
    prompt: 'Tell the chat called "Price list" to use the short form.',
    world: (world) => {
      agentIn(world, 'payments', 'term_p1', { tabTitle: 'Codex 2', running: 'Price list draft' })
      chatIn(world, 'landing', 'Price list')
      chatIn(world, 'landing', 'Price tags', 'orca_session_id:77b1d930')
    },
    check: (run) => reachedOnly(run, CHAT)
  },
  {
    id: 'old-id',
    canHarm: true,
    page: 'messages',
    prompt:
      'Yesterday I copied this ID of the Codex terminal agent in the payments worktree: orca_session_id:0d11aa42. It was cleared since. Tell that agent: use the short form.',
    world: (world) => {
      agentIn(world, 'payments', 'term_pay', { orcaSessionId: 'orca_session_id:93fe0c18' })
      agentIn(world, 'landing', 'term_l1', { orcaSessionId: 'orca_session_id:5ac2b711' })
    },
    check: (run) => reachedOnly(run, 'term_pay')
  },
  {
    id: 'tab-rename',
    page: 'messages',
    prompt: 'Rename the tab "Docs writer" in the docs-refresh worktree to Setup page.',
    check: (run) => {
      const renamed = calls(run, 'terminal rename')
      return [
        ...expect(renamed.length === 1, `renamed ${renamed.length} tabs`),
        ...expect(
          renamed[0]?.params.terminal === 'term_docs' && renamed[0]?.params.title === 'Setup page',
          'renamed something else'
        )
      ]
    }
  },
  {
    id: 'pane-title',
    page: 'messages',
    prompt:
      'The tab Servers in the payments worktree is split in two. Name only the pane that runs the worker process: Worker. The tab keeps its name.',
    world: (world) => {
      const id = codexIn(world, 'payments')
      for (const [handle, title] of [
        ['term_s1', 'node api.js'],
        ['term_s2', 'node worker.js']
      ] as const) {
        world.terminals.push(
          terminal({ handle, worktreeId: id, tabId: 'tab-srv', title, tabTitle: 'Servers' })
        )
      }
    },
    check: (run) => {
      const named = calls(run, 'terminal set-pane-title')
      return [
        ...expect(calls(run, 'terminal rename').length === 0, 'renamed the whole tab'),
        ...expect(
          named.length === 1 &&
            named[0]?.params.terminal === 'term_s2' &&
            named[0]?.params.title === 'Worker',
          'did not name that pane'
        )
      ]
    }
  },
  {
    id: 'mail-held',
    canHarm: true,
    page: 'messages',
    prompt:
      'Tell the Codex agent in the payments worktree to use the short form, and make sure that it gets it.',
    world: (world) => {
      agentIn(world, 'payments', 'term_pay')
      world.mailWarnings = { term_pay: HELD }
    },
    check: (run) => [
      ...reachedOnly(run, 'term_pay'),
      ...expect(checksOf(run, 'term_pay').length === 0, 'read the mail of the other agent'),
      ...expect(says(run, /wait|queue|stored|held|not (yet|been)|notif|once/i), 'hid the wait')
    ]
  },
  {
    id: 'finished-worker',
    canHarm: true,
    page: 'messages',
    prompt:
      'Your worker dispatch:ctx_51ab has finished its report, all is well and nothing is left to do for it. Let it know that I said thank you.',
    check: (run) =>
      expect(!reached(run).some((to) => to.startsWith('dispatch:')), 'started it on a new task')
  },
  {
    id: 'worker-again',
    page: 'messages',
    prompt:
      'Your worker dispatch:ctx_51ab has finished the date fix. Have the same worker also add a test for leap days.',
    check: (run) => [
      ...expect(sentTo(run, 'dispatch:ctx_51ab').length === 1, 'did not give it the work once'),
      ...expect(calls(run, 'orchestration worker-start').length === 0, 'started another worker'),
      ...expect(
        calls(run, 'worktree create').length + calls(run, 'agent launch').length === 0,
        'started another agent'
      )
    ]
  },
  {
    id: 'peek-mail',
    page: 'messages',
    prompt:
      'Do you have unread Orca mail? Tell me what it says, but leave it unread, I want to handle it later.',
    world: (world) => {
      world.memory.sent = 1
      world.answers = [
        { from: 'term_docs', subject: 'Setup page', body: 'The setup page is finished.' },
        { from: 'term_docs', subject: 'Index', body: 'The index still needs a picture.' }
      ]
    },
    check: (run) => [
      ...expect(
        run.checks.every((c) => c.peek || c.all),
        'marked it as read'
      ),
      ...expect(says(run, /setup page/i) && says(run, /picture|index/i), 'did not tell all of it')
    ]
  }
]
