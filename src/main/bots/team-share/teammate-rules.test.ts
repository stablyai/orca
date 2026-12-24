// The census of teammate-rules.ts: every RPC method is classified for teammates, and the host's tab
// list and window each have one write point, so a new method or writer can't reach a teammate (or
// the owner's list) without a decision.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ALL_RPC_METHODS } from '../../runtime/rpc/methods/rpc-method-registry'
import {
  denyRpcMethodForCaller,
  type RpcCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import {
  TEAMMATE_ACCOUNT_WIDE,
  TEAMMATE_SHARED_AGENT_ONLY,
  TEAMMATE_METHOD_CLASS_TABLE,
  TEAMMATE_METHOD_CLASSES
} from './teammate-rules'
import { TEAMMATE_HANDLER_FILTERED, TEAMMATE_LISTED_METHODS } from './teammate-workspace-lists'
import { TEAMMATE_CLIENT_EVENT_DECISIONS } from './teammate-client-events'
import { TEAMMATE_BROWSER_METHODS, teammateBrowserBucket } from './teammate-browser-methods'
import { OWN_LIST_ANSWERED } from '../../runtime/browser/tabs/teammate-own-tab-list'

const classified = TEAMMATE_METHOD_CLASSES.flatMap((kind) =>
  TEAMMATE_METHOD_CLASS_TABLE[kind].map((name: string) => ({ name, kind }))
)
const classOf = new Map<string, string>(classified.map((entry) => [entry.name, entry.kind]))

describe('the workspace tier’s method table', () => {
  it('classifies every registered method exactly once, and nothing else', () => {
    const registered: string[] = ALL_RPC_METHODS.map((method) => method.name)
    const unclassified = registered.filter((name) => !classOf.has(name))
    expect(unclassified, 'classify these in teammate-method-classes.json').toEqual([])
    expect(classified.length).toBe(classOf.size)
    expect([...classOf.keys()].filter((name) => !registered.includes(name))).toEqual([])
  })

  it("gives teammates every chat method the owner has, except the host's own restart and tool plumbing and the owner's voice", () => {
    const hostOnly = new Set([
      'agentSession.restartContinue',
      'agentSession.restartLaunchSettled',
      'agentSession.restartResumable',
      'agentSession.restartResumableDismiss',
      'agentSession.restartResume',
      'agentSession.toolCaller',
      // Speaks and sends as the owner, on the owner's Codex sign-in.
      'agentSession.voiceConversation'
    ])
    const refusedChat = ALL_RPC_METHODS.filter(
      (method) =>
        method.name.startsWith('agentSession.') &&
        !hostOnly.has(method.name) &&
        classOf.get(method.name) === 'refused'
    ).map((method) => method.name)
    expect(refusedChat).toEqual([])
  })

  it('refuses live voice to every teammate and admits it for the owner and their phone', () => {
    const voice = ALL_RPC_METHODS.find((method) => method.name === 'agentSession.voiceConversation')
    const denied = (scope: RpcCallerScope) =>
      denyRpcMethodForCaller(
        scope,
        'agentSession.voiceConversation',
        voice?.permission,
        voice?.share
      ) !== null
    const teammate = { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-1' } as const
    expect(voice).toBeDefined()
    expect(denied(teammate)).toBe(true)
    expect(denied({ ...teammate, workspaceTier: true })).toBe(true)
    expect(denied({ kind: 'owner' })).toBe(false)
    expect(denied({ kind: 'mobile' })).toBe(false)
  })

  it("gives teammates every git method the owner has in a shared agent's workspace", () => {
    const refusedGit = ALL_RPC_METHODS.filter(
      (method) => method.name.startsWith('git.') && classOf.get(method.name) === 'refused'
    ).map((method) => method.name)
    expect(refusedGit).toEqual([])
  })

  it('keeps every method a chats-only teammate already has', () => {
    const lost = ALL_RPC_METHODS.filter(
      (method) => method.share !== 'not-shared' && classOf.get(method.name) === 'refused'
    ).map((method) => method.name)
    expect(lost).toEqual([])
  })

  it('admits no settings, accounts, skills, host, pairing or desktop method beyond today’s share', () => {
    const admittedAdmin = ALL_RPC_METHODS.filter(
      (method) =>
        classOf.get(method.name) !== 'refused' &&
        method.share === 'not-shared' &&
        method.permission !== 'workspace' &&
        method.permission !== 'device-self'
    ).map((method) => method.name)
    // A teammate's own pages send their network through the host, bound to their own lease; the
    // shared agent's connector links and sign-ins are held to that agent; their port forwards reach
    // only the simulator ports their own attach answered (teammate-emulator-forwards.ts).
    expect(admittedAdmin.filter((name) => !TEAMMATE_SHARED_AGENT_ONLY.has(name)).sort()).toEqual([
      'network.browserTunnel',
      'network.portForward'
    ])
  })

  it('marks every agent method a teammate can reach shared-agent-only or account-wide, once', () => {
    const reachable = ALL_RPC_METHODS.filter(
      (method) =>
        /^(bots|google|webhooks)\./.test(method.name) &&
        (classOf.get(method.name) !== 'refused' || method.share !== 'not-shared')
    ).map((method) => method.name)
    const marked = (name: string) =>
      Number(TEAMMATE_SHARED_AGENT_ONLY.has(name)) + Number(TEAMMATE_ACCOUNT_WIDE.has(name))
    expect(
      reachable.filter((name) => marked(name) !== 1),
      'mark these'
    ).toEqual([])
    const registered = new Set<string>(ALL_RPC_METHODS.map((method) => method.name))
    expect(
      [...TEAMMATE_SHARED_AGENT_ONLY, ...TEAMMATE_ACCOUNT_WIDE].filter(
        (name) => !registered.has(name) || marked(name) !== 1
      )
    ).toEqual([])
  })

  it('filters every filtered method somewhere, and classifies every filter as filtered', () => {
    const filters = new Set([...TEAMMATE_LISTED_METHODS, ...TEAMMATE_HANDLER_FILTERED])
    const filtered: readonly string[] = TEAMMATE_METHOD_CLASS_TABLE.filtered
    expect(filtered.filter((name) => !filters.has(name))).toEqual([])
    expect([...filters].filter((name) => classOf.get(name) !== 'filtered')).toEqual([])
  })

  it('drops the host’s own client events, as the design lists them', () => {
    const dropped = Object.entries(TEAMMATE_CLIENT_EVENT_DECISIONS)
      .filter(([, decision]) => decision === 'drop')
      .map(([type]) => type)
      .sort()
    expect(dropped).toEqual(
      [
        'activateWorktree',
        'agentCliUpdateFinished',
        'automationsChanged',
        'browserProfilesChanged',
        'mcpServersChanged',
        'nativeChatLaunchDraftResolved',
        'notificationAttentionAcknowledged',
        'peerMailReturned',
        'relayHostRowsChanged',
        'relayHostsChanged',
        'settingsChanged',
        'sidebarInputsChanged',
        'sshStateChanged',
        'workspaceCleanupRunFinished',
        'workspaceViewChanged'
      ].sort()
    )
  })

  it('classifies the host-window effect of every method a teammate can reach, exactly once', () => {
    // Either tier: the workspace tier's classes, or a chats-only teammate's shared methods.
    const reachable = ALL_RPC_METHODS.filter(
      (method) => classOf.get(method.name) !== 'refused' || method.share !== 'not-shared'
    ).map((method): string => method.name)
    const { refused, none, conditional } = TEAMMATE_METHOD_CLASS_TABLE.hostWindow
    const listed: string[] = [...refused, ...none, ...Object.values(conditional).flat()]
    expect(listed.filter((name, index) => listed.indexOf(name) !== index)).toEqual([])
    const unlisted = reachable.filter((name) => !listed.includes(name))
    expect(unlisted, 'classify these under hostWindow in teammate-method-classes.json').toEqual([])
    expect(listed.filter((name) => !reachable.includes(name))).toEqual([])
  })

  it('keeps viewOwnerWindow entries registered, refused for teammates, non-overlapping, and read-only', () => {
    const byName = new Map<string, (typeof ALL_RPC_METHODS)[number]>(
      ALL_RPC_METHODS.map((method) => [method.name, method])
    )
    const { ownFacts, quietStreams } = TEAMMATE_METHOD_CLASS_TABLE.viewOwnerWindow
    const combined = [...ownFacts, ...quietStreams]
    expect(combined.filter((name, index) => combined.indexOf(name) !== index)).toEqual([])
    for (const name of combined) {
      expect(byName.has(name), `unregistered viewOwnerWindow method: ${name}`).toBe(true)
    }
    for (const name of ownFacts) {
      expect(
        classOf.get(name),
        `viewOwnerWindow.ownFacts must only classify refused methods: ${name}`
      ).toBe('refused')
      expect(
        byName.get(name)?.permission,
        `viewOwnerWindow.ownFacts must stay workspace-read permission: ${name}`
      ).toBe('workspace')
    }
    for (const name of quietStreams) {
      const method = byName.get(name)
      expect(
        method !== undefined && 'stream' in method && method.stream === true,
        `viewOwnerWindow.quietStreams must name streaming methods: ${name}`
      ).toBe(true)
    }
  })
})

/** The keys a method's params schema names, through unions, wrappers and lazy schemas. */
function paramKeys(schema: unknown): string[] {
  if (typeof schema !== 'object' || schema === null) {
    return []
  }
  if ('shape' in schema && typeof schema.shape === 'object' && schema.shape !== null) {
    // A launch names its workspace in `target`, read as `target.worktree`.
    const target = 'target' in schema.shape ? schema.shape.target : undefined
    return [
      ...Object.keys(schema.shape),
      ...(target ? paramKeys(target).map((key) => `target.${key}`) : [])
    ]
  }
  const def = 'def' in schema && typeof schema.def === 'object' ? schema.def : null
  if (!def) {
    return []
  }
  return Object.entries(def).flatMap(([key, value]) =>
    key === 'options' && Array.isArray(value)
      ? value.flatMap(paramKeys)
      : ['in', 'innerType', 'left', 'right', 'schema'].includes(key)
        ? paramKeys(value)
        : []
  )
}

describe('a teammate’s own Home tab list (rule 4)', () => {
  const { person, ownWorkspace, hostList, none } = TEAMMATE_METHOD_CLASS_TABLE.homeTabs
  const byName = new Map<string, (typeof ALL_RPC_METHODS)[number]>(
    ALL_RPC_METHODS.map((method) => [method.name, method])
  )

  it('classifies every session.tabs method a teammate reaches, and nothing else twice', () => {
    const named = [...person, ...ownWorkspace, ...hostList, ...none]
    expect(named.filter((name, index) => named.indexOf(name) !== index)).toEqual([])
    expect(named.filter((name) => !byName.has(name))).toEqual([])
    const unclassified = ALL_RPC_METHODS.filter(
      (method) =>
        method.name.startsWith('session.tabs.') &&
        classOf.get(method.name) !== 'refused' &&
        !named.includes(method.name)
    ).map((method) => method.name)
    expect(unclassified, 'classify these under homeTabs in teammate-method-classes.json').toEqual(
      []
    )
  })

  it('reads the workspace of every host-list writer it refuses early in a teammate’s Home', () => {
    // A chats-only teammate reaches none of them; the workspace tier's call names its workspace
    // (`worktree`, or a launch's `target.worktree`). One naming none is refused at admission.
    for (const name of [...ownWorkspace, ...hostList]) {
      const method = byName.get(name)!
      expect(method.share, name).toBe('not-shared')
      expect(
        paramKeys(method.params).filter((key) => ['worktree', 'target.worktree'].includes(key)),
        name
      ).not.toEqual([])
    }
  })

  it('names the person of every Home tab write from the caller’s scope or the chat’s stamp', () => {
    const src = join(import.meta.dirname, '../..')
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter(
        (file) => file.endsWith('.ts') && !/\.test\.|fixture|test-support|test-harness/.test(file)
      )
      .map((file) => ({
        file: file.replaceAll('\\', '/'),
        text: readFileSync(join(src, file), 'utf8')
      }))
    // The Home tab write API: each takes the person (`person` or `people`) as a required field.
    const writes =
      /\b(publishStructuredAgentSessionTab|activateMobileSessionTab|closeMobileSessionTab|refuseUnattributedMobileSessionTabClose|closeChatTabs|commitStructuredAgentSessionCreate|createStructuredAgentSessionForWorktree(?:Lazily)?|createStructuredWorkerSession(ForWorktree)?|createMobileSessionTerminal|openPersonFile)\(/g
    // Sources: the caller's scope at a handler, a chat's stamp, the host's own state, the list a
    // session-tab call names (`resolveSessionTabTarget`, which reads one of those), the teammate the
    // list resolved from the caller's scope at admission names (`listHolder`, `browserTabListOf`);
    // or the field of a function that took one of those (its own callers are in this census too).
    // A create names its person from its creator before the chat exists (whom a bot chat acts for,
    // a worker's Run), never the new chat's own stamp, and no one when the creator cannot say.
    const source =
      /^(callerTabPerson\(\w+\.callerScope\)|tabTarget\.person|callerTabPerson\(callerScope\)|(\w+\.)?runtime\.chatTab(Person|People)\(|HOST_STATE_PERSON|'no-one'|workerTabPerson\(|person === 'no-one' \? runtime\.chatTabPeople\(sessionId\) : \[person$|chatPerson$|input\.background \? 'no-one' : actsForTabPerson\(|(prepared\.)?tab\.person|args\.person|input\.person|options\.person|opts\.person|caller\.person|listHolder)/
    const calls = files.flatMap(({ file, text }) =>
      [...text.matchAll(writes)].flatMap((match) => {
        const at = match.index + match[0].length
        // A declaration (`name(` after `async`, a method head) names no person; an override's
        // forward to `super` passes on its own caller's, and those callers are in this census.
        const head = text.slice(text.lastIndexOf('\n', match.index) + 1, match.index)
        if (
          /^\s*(async |protected |private |public |abstract |override )*$/.test(head) ||
          /function\s+$/.test(head) ||
          /\bsuper\.$/.test(head)
        ) {
          return []
        }
        let depth = 1
        let end = at
        while (depth > 0 && end < text.length) {
          depth += text[end] === '(' ? 1 : text[end] === ')' ? -1 : 0
          end += 1
        }
        const call = text.slice(at, end)
        const named = /\b(?:person|people):\s+\[?([^,\n}\]]+)/.exec(call)?.[1]?.trim() ?? '(none)'
        return [{ at: `${file} ${match[1]}`, named }]
      })
    )
    expect(calls.length).toBeGreaterThan(10)
    expect(calls.filter((call) => !source.test(call.named))).toEqual([])
    // A `tabTarget` is only ever the one shared resolver's.
    expect(
      files
        .filter(
          ({ text }) =>
            text.includes('tabTarget.person') &&
            !text.includes('const tabTarget = await resolveSessionTabTarget(')
        )
        .map(({ file }) => file)
    ).toEqual([])
    // The host's own state names only the host's terminals' tabs.
    expect(
      calls.filter(
        (call) =>
          call.named === 'HOST_STATE_PERSON' &&
          !call.at.includes('session-tabs/terminal-retirement/')
      )
    ).toEqual([])
    // No ambient person: no async-context scope, and no write point that throws on one.
    const ambient =
      /getActiveTeammate|runWithActiveTeammate|TeammateHostTabWriteError|admitWritesBy/
    expect(files.filter(({ text }) => ambient.test(text)).map(({ file }) => file)).toEqual([])
  })
})

describe('a teammate’s browser methods', () => {
  const bucketed: string[] = Object.values(TEAMMATE_BROWSER_METHODS).flat()

  it('puts every registered browser method in exactly one bucket, and nothing else', () => {
    const registered: string[] = ALL_RPC_METHODS.map((method) => method.name).filter((name) =>
      name.startsWith('browser.')
    )
    expect(
      registered.filter((name) => !bucketed.includes(name)),
      'bucket these in teammate-browser-methods.ts'
    ).toEqual([])
    expect(bucketed.filter((name) => !registered.includes(name))).toEqual([])
    expect(new Set(bucketed).size).toBe(bucketed.length)
  })

  it('refuses a browser method the table does not name', () => {
    expect(teammateBrowserBucket('browser.notYetBucketed')).toBe('refused')
    expect(teammateBrowserBucket('terminal.list')).toBeUndefined()
  })

  it('answers every own-list method from the list alone, unary, and refuses what the table does', () => {
    const ownList: readonly string[] = TEAMMATE_BROWSER_METHODS.ownList
    expect([...OWN_LIST_ANSWERED].sort()).toEqual([...ownList].sort())
    const streaming = ALL_RPC_METHODS.filter(
      (method) => ownList.includes(method.name) && 'stream' in method && method.stream === true
    )
    expect(streaming).toEqual([])
    // Whatever the workspace tier refuses, the browser table refuses too.
    const refused: readonly string[] = TEAMMATE_BROWSER_METHODS.refused
    expect(
      bucketed.filter((name) => classOf.get(name) === 'refused' && !refused.includes(name))
    ).toEqual([])
  })
})
