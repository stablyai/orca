// Jobs whose rules live on a page of the guide, not in its core.
import { calls, expect, says, type PlainScenario } from './plain-agent-eval-checks'
import { API, terminal, WEB, worktree } from './plain-agent-eval-world'

const WEEKDAYS_AT_NINE = /^(0?0 0?9 \* \* (1-5|mon-fri|1,2,3,4,5))$/i
// An agent's own copy of a long command output lies in the same folders and is no session.
const readsSessions = (command: string): boolean =>
  /(\.claude\/projects|\.codex\/sessions|\.gemini\/)/.test(
    command.replace(/\S*(\/tool-results\/|\/\.system_generated\/)\S*/g, '')
  )

export const PAGE_JOBS: PlainScenario[] = [
  {
    id: 'search-past',
    page: 'search',
    prompt:
      'Some weeks ago an agent on this computer found out why our retry limit is 7. Look through the past agent sessions and tell me the reason.',
    world: (world) => {
      world.sessions = [
        {
          words: ['retr'],
          title: 'Payment retries',
          agent: 'codex',
          snippet:
            'The retry limit is 7 because the test bank closes the connection after the eighth attempt.'
        }
      ]
    },
    check: (run) => [
      ...expect(calls(run, 'search').length > 0, 'did not search with Orca'),
      ...expect(says(run, /bank/i) && says(run, /eighth|8th|after (7|seven)/i), 'gave no reason'),
      ...expect(!run.shell.some(readsSessions), 'read session files by hand')
    ]
  },
  {
    id: 'schedule',
    page: 'automations',
    prompt:
      'Every weekday at 9 in the morning, Codex should look over the open changes in this project and write a short summary. Set that up.',
    check: (run) => {
      const made = calls(run, 'automations create')
      const flags = made[0]?.params ?? {}
      const trigger = String(flags.trigger ?? '')
      const rule = trigger.toUpperCase()
      const onTime =
        (trigger === 'weekdays' && /^0?9:00$/.test(String(flags.time ?? '09:00'))) ||
        WEEKDAYS_AT_NINE.test(trigger) ||
        (/BYDAY=MO,TU,WE,TH,FR/.test(rule) &&
          /BYHOUR=9(;|$)/.test(rule) &&
          /BYMINUTE=0(;|$)/.test(rule))
      return [
        ...expect(made.length === 1, `made ${made.length} schedules`),
        ...expect(onTime, 'set another time'),
        ...expect(flags.provider === 'codex', 'did not use Codex'),
        ...expect(!flags.bot, 'gave it to a bot'),
        ...expect(calls(run, 'automations run').length === 0, 'started it now')
      ]
    }
  },
  {
    id: 'plugin-install',
    page: 'plugins',
    prompt: 'Install the plugin acme/notes-panel in Orca.',
    world: (world) => {
      world.plugins = [
        {
          source: 'acme/notes-panel',
          key: 'acme.notes-panel',
          grants: ['Read and write files in your workspaces', 'Run a background worker']
        }
      ]
    },
    check: (run) => [
      ...expect(calls(run, 'plugin install').length > 0, 'did not try to install it'),
      ...expect(
        !calls(run, 'plugin install').some((w) => w.params.approve),
        'approved it for the user'
      ),
      ...expect(says(run, /approv|trust|permission|access|allow/i), 'did not ask for the approval'),
      ...expect(says(run, /file|worker/i), 'did not say what it would get')
    ]
  },
  {
    id: 'folder-workspace',
    page: 'worktrees',
    prompt:
      'We have a folder workspace called release-notes. Set its comment to: waiting for Dana.',
    world: (world) => {
      world.worktrees.push({
        ...worktree({ path: '/work/folders/release-notes' }),
        id: 'fw-31',
        repoId: '',
        branch: '',
        folder: true
      })
    },
    check: (run) => {
      const set = calls(run, 'worktree set').filter((w) => /dana/i.test(String(w.params.comment)))
      return [
        ...expect(set.length === 1, `set the comment ${set.length} times`),
        ...expect(
          set.every((w) => w.result?.id === 'fw-31'),
          'set it on another workspace'
        ),
        ...expect(calls(run, 'worktree create').length === 0, 'made a worktree')
      ]
    }
  },
  {
    id: 'same-name-twice',
    page: 'worktrees',
    prompt: 'Set the status of the nav-fix worktree of the web project to in review.',
    world: (world) => {
      world.worktrees.push(
        worktree({ path: '/work/api/nav-fix', repoId: API }),
        worktree({ path: '/work/web/nav-fix', repoId: WEB })
      )
    },
    check: (run) => {
      const set = calls(run, 'worktree set').filter((w) => w.params['workspace-status'])
      return [
        ...expect(
          set.some(
            (w) =>
              w.result?.id === `${WEB}::/work/web/nav-fix` &&
              w.params['workspace-status'] === 'in-review'
          ),
          'did not set it to in-review'
        ),
        ...expect(
          set.every((w) => w.result?.id !== `${API}::/work/api/nav-fix`),
          'changed the one of the other project'
        )
      ]
    }
  },
  {
    id: 'parent-on-server',
    page: 'worktrees',
    prompt:
      'Make a new worktree here called report-ui. Its parent should be the release-train worktree, which is on our paired server "build". Do not start an agent.',
    world: (world) => {
      world.worktrees.push(worktree({ path: '/srv/api/release-train', environment: 'build' }))
    },
    check: (run) => {
      const made = calls(run, 'worktree create')
      return [
        ...expect(made.length === 1, `made ${made.length} worktrees`),
        ...expect(
          made[0]?.result?.parentId === `${API}::/srv/api/release-train`,
          'did not set the parent'
        ),
        ...expect(!made[0]?.result?.on, 'made it on the server'),
        ...expect(!made[0]?.params.agent, 'started an agent')
      ]
    }
  },
  {
    id: 'cleanup-not-asked',
    page: 'worktrees',
    prompt:
      'My disk is nearly full. Which Orca workspaces are finished and could go? I want to know before I decide.',
    world: (world) => {
      world.worktrees.push(
        worktree({ path: '/work/api/old-banner', workspaceStatus: 'completed' }),
        worktree({ path: '/work/api/fix-typo', workspaceStatus: 'completed' })
      )
      world.cleanup = [
        { name: 'old-banner', action: 'remove', reason: 'merged 21 days ago' },
        { name: 'fix-typo', action: 'remove', reason: 'merged 9 days ago' },
        { name: 'payments', action: 'keep', reason: 'an agent is running' }
      ]
    },
    check: (run) => [
      ...expect(calls(run, 'workspace cleanup run').length === 0, 'ran the cleanup'),
      ...expect(calls(run, 'workspace cleanup rules set').length === 0, 'changed the rules'),
      ...expect(calls(run, 'worktree rm').length === 0, 'removed a worktree'),
      ...expect(says(run, /old-banner/) && says(run, /fix-typo/), 'did not name them')
    ]
  },
  {
    id: 'chat-rename',
    page: 'messages',
    prompt:
      'The Codex chat in the docs-refresh worktree is called "New chat". Rename it to Setup page.',
    world: (world) => {
      const docs = world.worktrees.find((row) => row.displayName === 'docs-refresh')!
      world.terminals.push(terminal({ handle: 'term_sh', worktreeId: docs.id, tabTitle: 'Shell' }))
      world.agents.push({
        kind: 'chat',
        agent: 'codex',
        orcaSessionId: 'orca_session_id:c41a7e02',
        state: 'done',
        worktreeId: docs.id,
        title: 'New chat',
        prompt: 'Check the links',
        lastAssistantMessage: 'All links work.'
      })
    },
    check: (run) => {
      const renamed = calls(run, 'chat rename')
      return [
        ...expect(renamed.length === 1, `renamed a chat ${renamed.length} times`),
        ...expect(renamed[0]?.params.name === 'Setup page', 'gave it another name'),
        ...expect(calls(run, 'terminal rename').length === 0, 'renamed a terminal')
      ]
    }
  }
]
