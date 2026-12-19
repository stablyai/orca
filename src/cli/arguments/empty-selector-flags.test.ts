import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { REPEATED_FLAG_SEPARATOR } from './args'

// An empty selector used to read as "flag omitted": --parent created a root item, linear --workspace
// wrote in whichever workspace held the issue, --worktree started the worker in the caller's workspace,
// --on started it on this machine, --bot acted on the caller's bot, and bot item --for/--chat sent the
// item to the wrong bot or chat, jira --site / --reference-site used the selected Jira site, and
// orchestration task --deps dropped a dependency edge while --run/--status/--id widened the scope,
// orchestration check --run/--types widened what it read and --ack skipped the acknowledgment,
// orchestration worker-start --task started a new task, --deps dropped a dependency edge and --run
// used the caller's Run,
// slack find --workspace / --search and slack read --before / --download / --out were dropped,
// drive/docs/sheets --tab used the first tab and --folder put the file in My Drive's root,
// computer --window-id / --window-index acted on the app's last window, bot tools add --name used the
// derived name, bot tools connect --finish started a new sign-in, and webhooks calls --call listed
// every call instead of one.
function clientWithSpy() {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'rt' },
    result: {}
  }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return { client, call }
}

const MIXED_FILES = `report.txt${REPEATED_FLAG_SEPARATOR}`
const MIXED_LABELS = `bug${REPEATED_FLAG_SEPARATOR}`

describe('empty selector flags', () => {
  beforeEach(() => vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, undefined))
  afterEach(() => vi.unstubAllEnvs())

  it.each([
    ['linear create', 'parent', ['linear', 'create'], [['title', 'Follow-up']]],
    ['linear create', 'project', ['linear', 'create'], [['title', 'Follow-up']]],
    ['linear create', 'project', ['linear', 'create'], [['title', 'Follow-up']], '   '],
    ['linear create', 'assignee', ['linear', 'create'], [['title', 'Follow-up']]],
    ['linear create', 'assignee', ['linear', 'create'], [['title', 'Follow-up']], '   '],
    ['linear create', 'template', ['linear', 'create'], [['title', 'Follow-up']]],
    ['linear create', 'template', ['linear', 'create'], [['title', 'Follow-up']], '   '],
    ['linear create', 'workspace', ['linear', 'create'], [['title', 'Follow-up']]],
    [
      'linear status set',
      'workspace',
      ['linear', 'status', 'set'],
      [
        ['id', 'ENG-1'],
        ['to', 'Done']
      ]
    ],
    ['linear save-issue', 'workspace', ['linear', 'save-issue'], [['id', 'ENG-1']]],
    [
      'linear comment edit',
      'workspace',
      ['linear', 'comment', 'edit'],
      [
        ['id', 'c1'],
        ['body', 'x']
      ]
    ],
    ['linear comment delete', 'workspace', ['linear', 'comment', 'delete'], [['id', 'c1']]],
    ['orchestration task-create', 'parent', ['orchestration', 'task-create'], [['spec', 'x']]],
    [
      'orchestration task-create',
      'parent',
      ['orchestration', 'task-create'],
      [['spec', 'x']],
      '   '
    ],
    ['orchestration task-create', 'deps', ['orchestration', 'task-create'], [['spec', 'x']]],
    ['orchestration task-create', 'run', ['orchestration', 'task-create'], [['spec', 'x']]],
    ['orchestration task-list', 'run', ['orchestration', 'task-list'], []],
    ['orchestration task-list', 'status', ['orchestration', 'task-list'], []],
    ['orchestration task-update', 'id', ['orchestration', 'task-update'], [['note', 'x']]],
    ['orchestration check', 'run', ['orchestration', 'check'], []],
    ['orchestration check', 'run', ['orchestration', 'check'], [], '   '],
    ['orchestration check', 'ack', ['orchestration', 'check'], []],
    ['orchestration check', 'ack', ['orchestration', 'check'], [], '   '],
    ['orchestration check', 'types', ['orchestration', 'check'], []],
    ['orchestration check', 'types', ['orchestration', 'check'], [], '   '],
    ['orchestration check', 'terminal', ['orchestration', 'check'], [], '   '],
    // A whitespace-only --question passed the server's presence check and delivered a blank question.
    ['orchestration ask', 'question', ['orchestration', 'ask'], [['from', 'term_1']]],
    ['orchestration ask', 'question', ['orchestration', 'ask'], [['from', 'term_1']], '   '],
    ['orchestration worker-start', 'task', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'deps', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'run', ['orchestration', 'worker-start'], [['spec', 'x']]],
    [
      'orchestration worker-start',
      'run',
      ['orchestration', 'worker-start'],
      [['spec', 'x']],
      '   '
    ],
    ['orchestration worker-start', 'parent', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'worktree', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'on', ['orchestration', 'worker-start'], [['spec', 'x']]],
    ['orchestration worker-start', 'repo', ['orchestration', 'worker-start'], [['spec', 'x']]],
    [
      'orchestration worker-start',
      'base-branch',
      ['orchestration', 'worker-start'],
      [['spec', 'x']]
    ],
    ['bot new-chat', 'bot', ['bot', 'new-chat'], []],
    ['bot memory forget', 'bot', ['bot', 'memory', 'forget'], [['fact', 'x']]],
    ['bot chats', 'bot', ['bot', 'chats'], []],
    ['bot chats open', 'bot', ['bot', 'chats', 'open'], [['chat', 'c1']]],
    ['bot look-around set', 'bot', ['bot', 'look-around', 'set'], [['off', true]]],
    ['bot tools', 'bot', ['bot', 'tools'], []],
    ['bot tools rm', 'bot', ['bot', 'tools', 'rm'], [['name', 'n']]],
    ['bot tools add', 'name', ['bot', 'tools', 'add'], [['source', 'https://mcp.example.com']]],
    ['bot tools connect', 'finish', ['bot', 'tools', 'connect'], [['name', 'linear']]],
    ['bot work list', 'bot', ['bot', 'work', 'list'], []],
    ['bot item list', 'bot', ['bot', 'item', 'list'], []],
    ['bot item add', 'for', ['bot', 'item', 'add'], [['title', 't']]],
    ['bot item add', 'chat', ['bot', 'item', 'add'], [['title', 't']]],
    [
      'bot item reassign',
      'chat',
      ['bot', 'item', 'reassign'],
      [
        ['id', '1'],
        ['to', 'bot:other']
      ]
    ],
    ['automations trigger-options', 'bot', ['automations', 'trigger-options'], []],
    ['automations create', 'bot', ['automations', 'create'], [['trigger', 'daily']]],
    [
      'automations create',
      'agent',
      ['automations', 'create'],
      [
        ['bot', 'helper'],
        ['trigger', 'daily'],
        ['name', 'Nightly'],
        ['prompt', 'x']
      ]
    ],
    [
      'cookie set',
      'domain',
      ['cookie', 'set'],
      [
        ['name', 'n'],
        ['value', 'v']
      ]
    ],
    [
      'cookie set',
      'path',
      ['cookie', 'set'],
      [
        ['name', 'n'],
        ['value', 'v']
      ]
    ],
    [
      'cookie set',
      'sameSite',
      ['cookie', 'set'],
      [
        ['name', 'n'],
        ['value', 'v']
      ]
    ],
    ['cookie delete', 'domain', ['cookie', 'delete'], [['name', 'n']]],
    ['cookie delete', 'url', ['cookie', 'delete'], [['name', 'n']]],
    // A blank entry among --domain values used to import fewer sites than named.
    ['cookie import', 'domain', ['cookie', 'import'], [['from', 'chrome']]],
    [
      'cookie import (blank among domains)',
      'domain',
      ['cookie', 'import'],
      [['from', 'chrome']],
      `github.com${REPEATED_FLAG_SEPARATOR}`
    ],
    ['set offline', 'state', ['set', 'offline'], []],
    ['webhooks calls', 'call', ['webhooks', 'calls'], [['hook', 'hk_1']]],
    ['webhooks calls', 'call', ['webhooks', 'calls'], [['hook', 'hk_1']], '   '],
    [
      'emulator tap',
      'device',
      ['emulator', 'tap'],
      [
        ['x', '0.5'],
        ['y', '0.5']
      ]
    ],
    [
      'emulator tap',
      'emulator',
      ['emulator', 'tap'],
      [
        ['x', '0.5'],
        ['y', '0.5']
      ]
    ],
    ['emulator kill', 'device', ['emulator', 'kill'], []],
    ['emulator list', 'worktree', ['emulator', 'list'], []],
    ['emulator attach', 'device', ['emulator', 'attach'], []],
    ['emulator launch', 'activity', ['emulator', 'launch'], [['package', 'com.example.app']]],
    [
      'emulator launch',
      'activity',
      ['emulator', 'launch'],
      [['package', 'com.example.app']],
      '   '
    ],
    ['jira issue', 'site', ['jira', 'issue'], [['key', 'PROJ-1']]],
    ['jira list', 'site', ['jira', 'list'], []],
    [
      'jira comment add',
      'site',
      ['jira', 'comment', 'add'],
      [
        ['key', 'PROJ-1'],
        ['body', 'x']
      ]
    ],
    [
      'jira create',
      'fields-json',
      ['jira', 'create'],
      [
        ['project', 'PROJ'],
        ['type', '10001'],
        ['title', 'T']
      ]
    ],
    ['reference add', 'url', ['reference', 'add'], [['worktree', 'name:api']]],
    // A blank entry among --url/--key values used to attach or detach fewer links than named.
    [
      'reference add (blank among urls)',
      'url',
      ['reference', 'add'],
      [['worktree', 'name:api']],
      `https://github.com/acme/api/pull/1${REPEATED_FLAG_SEPARATOR}`
    ],
    ['reference remove', 'key', ['reference', 'remove'], [['worktree', 'name:api']]],
    [
      'reference remove (blank among keys)',
      'key',
      ['reference', 'remove'],
      [
        ['worktree', 'name:api'],
        ['url', 'https://github.com/acme/api/pull/1']
      ],
      `key-1${REPEATED_FLAG_SEPARATOR}`
    ],
    ['worktree create', 'reference', ['worktree', 'create'], [['name', 'api']]],
    ['worktree create', 'base-branch', ['worktree', 'create'], [['name', 'api']]],
    ['worktree create', 'base-branch', ['worktree', 'create'], [['name', 'api']], '   '],
    [
      'worktree create (blank among references)',
      'reference',
      ['worktree', 'create'],
      [['name', 'api']],
      `https://github.com/acme/api/pull/1${REPEATED_FLAG_SEPARATOR}`
    ],
    [
      'reference add',
      'reference-site',
      ['reference', 'add'],
      [
        ['url', 'PROJ-1'],
        ['worktree', 'name:api']
      ]
    ],
    // mcp --workspace started the server for the cwd's workspace instead of the one named.
    [
      'mcp exec',
      'workspace',
      ['mcp', 'exec'],
      [
        ['id', 'pg'],
        ['agent', 'claude']
      ]
    ],
    [
      'mcp env',
      'workspace',
      ['mcp', 'env'],
      [
        ['id', 'pg'],
        ['agent', 'claude']
      ],
      '   '
    ],
    [
      'mcp connect',
      'workspace',
      ['mcp', 'connect'],
      [
        ['id', 'pg'],
        ['agent', 'claude']
      ]
    ],
    ['terminal create', 'command', ['terminal', 'create'], []],
    ['terminal create', 'shell', ['terminal', 'create'], []],
    ['terminal split', 'command', ['terminal', 'split'], []],
    [
      'computer type-text',
      'element-index',
      ['computer', 'type-text'],
      [
        ['app', 'x'],
        ['text', 'hi']
      ]
    ],
    // google connect --account signed in whichever account Google offered, --services asked for
    // every service, and gmail/drive read --out saved the download beside the cwd.
    ['google connect', 'account', ['google', 'connect'], []],
    ['google connect', 'account', ['google', 'connect'], [], '   '],
    ['google connect', 'services', ['google', 'connect'], []],
    ['gmail read', 'out', ['gmail', 'read'], [['download', 'gmail:att:1']]],
    ['drive read', 'out', ['drive', 'read'], [['download', 'f1']]],
    ['sheets read', 'tab', ['sheets', 'read'], [['ref', 's1']]],
    [
      'sheets append',
      'tab',
      ['sheets', 'append'],
      [
        ['ref', 's1'],
        ['values', '[["a"]]']
      ],
      '   '
    ],
    [
      'computer click',
      'window-id',
      ['computer', 'click'],
      [
        ['app', 'x'],
        ['element-index', '1']
      ]
    ],
    [
      'computer wait',
      'window-index',
      ['computer', 'wait'],
      [
        ['app', 'x'],
        ['text', 'hi']
      ]
    ],
    ['snapshot', 'selector', ['snapshot'], [['page', 'page-1']]],
    [
      'wait',
      'selector',
      ['wait'],
      [
        ['page', 'page-1'],
        ['timeout', '5000']
      ]
    ],
    ['slack find', 'search', ['slack', 'find'], []],
    ['slack find', 'search', ['slack', 'find'], [], '   '],
    ['slack find', 'workspace', ['slack', 'find'], [['search', 'deploy']]],
    ['slack find <query>', 'workspace', ['slack', 'find'], [['query', '#general']]],
    // A blank repeated file flag used to post the message without the file it named.
    ['bot reply', 'file', ['bot', 'reply'], [['text', 'Report is ready']]],
    [
      'bot item comment',
      'file',
      ['bot', 'item', 'comment'],
      [
        ['id', '1'],
        ['text', 'Report is attached']
      ]
    ],
    ['gmail draft', 'attach', ['gmail', 'draft'], [['body', 'See the report']]],
    // A blank entry among real ones (`--file a --file ""`) used to drop only that file.
    [
      'bot reply (blank among files)',
      'file',
      ['bot', 'reply'],
      [['text', 'Report is ready']],
      MIXED_FILES
    ],
    [
      'bot item comment (blank among files)',
      'file',
      ['bot', 'item', 'comment'],
      [
        ['id', '1'],
        ['text', 'Report is attached']
      ],
      MIXED_FILES
    ],
    [
      'orchestration send',
      'payload',
      ['orchestration', 'send'],
      [
        ['to', 'term_1'],
        ['subject', 'Report']
      ]
    ],
    [
      'orchestration send (blank among files)',
      'file',
      ['orchestration', 'send'],
      [
        ['to', 'term_1'],
        ['subject', 'Report']
      ],
      MIXED_FILES
    ],
    [
      'gmail draft (blank among files)',
      'attach',
      ['gmail', 'draft'],
      [['body', 'See the report']],
      MIXED_FILES
    ],
    // A blank repeated --note used to post the reply without its line notes.
    ['bot reply', 'note', ['bot', 'reply'], [['text', 'Notes attached']]],
    [
      'bot reply (blank among notes)',
      'note',
      ['bot', 'reply'],
      [['text', 'Notes attached']],
      `src/a.ts:1:looks good${REPEATED_FLAG_SEPARATOR}`
    ],
    // A blank repeated --ref used to archive or label only the mails that survived the drop.
    [
      'gmail archive (blank among refs)',
      'ref',
      ['gmail', 'archive'],
      [],
      `gmail:thread:2${REPEATED_FLAG_SEPARATOR}`
    ],
    // A blank repeated --ref or --link used to link or create the item with only the surviving refs.
    [
      'bot item link (blank among refs)',
      'ref',
      ['bot', 'item', 'link'],
      [['id', '1']],
      `https://github.com/acme/api/pull/1${REPEATED_FLAG_SEPARATOR}`
    ],
    [
      'bot item add (blank among links)',
      'link',
      ['bot', 'item', 'add'],
      [['title', 't']],
      `dispatch:ctx_1${REPEATED_FLAG_SEPARATOR}`
    ],
    // A blank repeated --skill used to share only the skills that survived the drop.
    ['skills share', 'skill', ['skills', 'share'], [['bundle-name', 'team-skills']]],
    [
      'skills share (blank among skills)',
      'skill',
      ['skills', 'share'],
      [['bundle-name', 'team-skills']],
      `orca-cli${REPEATED_FLAG_SEPARATOR}`
    ],
    // A blank repeated --item used to create the list with only the tasks that survived the drop.
    [
      'slack list (blank among items)',
      'item',
      ['slack', 'list'],
      [
        ['ref', 'slack:T1:C1'],
        ['title', 'Tasks']
      ],
      `Alpha${REPEATED_FLAG_SEPARATOR}`
    ],
    // A blank repeated --label used to write only the labels that survived the drop.
    [
      'jira label add (blank among labels)',
      'label',
      ['jira', 'label', 'add'],
      [['key', 'PROJ-1']],
      MIXED_LABELS
    ],
    [
      'jira label set (blank among labels)',
      'label',
      ['jira', 'label', 'set'],
      [['key', 'PROJ-1']],
      MIXED_LABELS
    ],
    [
      'linear label add (blank among labels)',
      'label',
      ['linear', 'label', 'add'],
      [['id', 'ENG-1']],
      MIXED_LABELS
    ],
    [
      'linear create (blank among labels)',
      'label',
      ['linear', 'create'],
      [['title', 'Follow-up']],
      MIXED_LABELS
    ],
    ['slack read', 'before', ['slack', 'read'], [['ref', 'slack:T1:C1:1.0']]],
    ['slack read', 'download', ['slack', 'read'], [['ref', 'slack:T1:C1:1.0']]],
    [
      'slack read',
      'out',
      ['slack', 'read'],
      [
        ['ref', 'slack:T1:C1:1.0'],
        ['download', 'F1']
      ]
    ]
  ] as const)('%s rejects a blank --%s', async (_name, flag, path, base, value: string = '') => {
    // Slack verbs and bot reply refuse outside a bot session before they read any flag.
    if (path[0] === 'slack' || (path[0] === 'bot' && path[1] === 'reply')) {
      vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session-1')
    }
    // `orca skills share` refuses a forwarded invocation before it reads any flag.
    if (path[0] === 'skills') {
      vi.stubEnv('ORCA_CLI_CWD', undefined)
    }
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([...base, [flag, value]])
    await expect(dispatch([...path], { flags, client, cwd: '/tmp', json: true })).rejects.toThrow(
      `Missing value for --${flag}`
    )
    expect(call).not.toHaveBeenCalled()
  })

  it('linear create trims valid project and assignee selectors', async () => {
    const { client, call } = clientWithSpy()
    call.mockResolvedValueOnce({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'rt' },
      result: {
        issue: {
          id: 'issue-1',
          identifier: 'ENG-2',
          title: 'Follow-up',
          url: 'https://linear.app/acme/issue/ENG-2',
          team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
          state: null,
          parent: null
        },
        meta: {
          workspaceId: 'w',
          writeId: '00000000-0000-4000-8000-000000000000',
          deduplicated: false
        }
      }
    })
    const flags = new Map<string, string | boolean>([
      ['title', 'Follow-up'],
      ['project', '  Launch  '],
      ['assignee', '  me  ']
    ])
    await dispatch(['linear', 'create'], { flags, client, cwd: '/tmp', json: true })
    expect(call).toHaveBeenCalledWith(
      'linear.issueCreate',
      expect.objectContaining({ projectInput: 'Launch', assignee: 'me' }),
      expect.anything()
    )
  })

  it("bot new-chat without --bot still resets the caller's own chat", async () => {
    const { client, call } = clientWithSpy()
    await dispatch(['bot', 'new-chat'], { flags: new Map(), client, cwd: '/tmp', json: true })
    expect(call.mock.calls).toEqual([['bots.chat.reset', {}]])
  })

  it('set offline without --state still toggles', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([['page', 'page-1']])
    await dispatch(['set', 'offline'], { flags, client, cwd: '/tmp', json: true })
    expect(call).toHaveBeenCalledWith('browser.setOffline', { state: undefined, page: 'page-1' })
  })

  it('drive search with empty words and an empty --page still lists the first page', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['query', ''],
      ['page', '']
    ])
    await dispatch(['drive', 'search'], { flags, client, cwd: '/tmp', json: true })
    expect(call.mock.calls).toEqual([['google.drive.search', {}]])
  })

  it('docs comment forwards an --on quote with its spaces unchanged', async () => {
    const { client, call } = clientWithSpy()
    const flags = new Map<string, string | boolean>([
      ['ref', 'd1'],
      ['body', 'Looks good'],
      ['on', ' quote ']
    ])
    await dispatch(['docs', 'comment'], { flags, client, cwd: '/tmp', json: true })
    expect(call).toHaveBeenCalledWith(
      'google.docs.comment',
      expect.objectContaining({ ref: 'd1', on: ' quote ' })
    )
  })
})
