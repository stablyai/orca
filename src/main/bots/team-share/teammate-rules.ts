// What a teammate (a caller whose scope is a share, `callerScope.kind === 'bot-share'`) reaches on the
// host, as one rule list. Each rule is decided once, from the caller scope stamped at admission
// (`botShareCallerScopeOf`); handlers and the tab store get the answer, never re-check the caller.
//
//  1. Methods. A teammate calls only what is declared for them: the workspace tier by the method's
//     `callers.teammate` class (`scoped` | `filtered` | `own`; unlisted is `refused`), read from
//     declared-rpc-callers.generated.ts, or from teammate-method-classes.json for a domain in
//     `RPC_DOMAINS_LISTED_BY_HAND`; a chats-only teammate by its `share` rule. `teammateMethodClass`.
//     A teammate reaches every chat of the shared agent, whoever it is for (`botShareReachesSession`);
//     whose a chat is decides only how it lists.
//  2. Workspaces. Every list and stream a teammate reads is kept to the shared agent's workspaces (its
//     Home and its workers' worktrees): `filtered` methods, through `withTeammateLists` or their
//     handlers (`TEAMMATE_HANDLER_FILTERED`, teammate-workspace-view.ts).
//  3. Host window. Nothing a teammate calls opens, focuses or drives the host's own window:
//     `reachesHostWindow` refuses by each reachable method's `hostWindow` class, and a host-list call
//     naming no workspace (the window would pick one) is refused at admission. A teammate person's
//     chat tab write never reaches the window. Worker workspaces are as for anyone. No one's act
//     moves another person's selected tab: a new tab is selected in a list only by that list's
//     holder (`selectsInList`), else on the creator's device alone, and a device of a list not its
//     person's keeps its own pick (`setListFollowerResolver`).
//  4. Tabs. Each person on the host has their own tab list in the agent's Home; every other workspace
//     has one list, shared by everyone who can reach it. Every Home tab write names its person
//     (`TabPerson`) as data, never from ambient state: a user action the caller's
//     (`callerTabPerson`, read from the request's scope at the handler), a system write about a chat
//     the chat's stamp (`chatTabPerson`: whom it acts for, written once when it starts), the host's
//     own terminals and saved tabs `HOST_STATE_PERSON`. `homeTabListOf` names the list it lands in:
//     a teammate's own in their agent's Home, the host's everywhere else, so the owner's list takes
//     owner writes, and a teammate's only on their view of his own workspace (`viewsOwnerList`),
//     where their tabs land in his list unfocused, as in a worker workspace. A teammate's Home list holds their chats and the terminals, pages and
//     files they open there. Their list holds each before it starts; a terminal's PTY record and a
//     page's record take the stamp (`holder`) when made, and every door that places a tab in a host
//     list or window reads it (the host's snapshot store, pane admission, orphan adoption, restored
//     placement, exit retirement, the page selection). Every reader that lists or acts on a
//     workspace's terminals or pages for someone takes that list (`ptyInList`, `pagesOf`); only work
//     on the workspace itself reads them all. A `homeTabs.ownWorkspace` write there lands in the
//     teammate's own workspace (`person:`, `resolveTabListTarget`). Stopping, closing or sleeping
//     all of a Home's terminals takes the caller's own list (a sleep keyed, told and recorded as
//     their own workspace's); other `homeTabs.hostList` methods (incl. sleeping the workspace) are
//     refused at admission when they name the teammate's Home.
//     Reads and streams use the device's list (`tabOwnerOf`), or the list a read names
//     (`viewedTabListOf`): anyone may watch anyone's list in the Home; watching writes nothing, and
//     closing a tab there names that list's person. The census test checks every write's person source.
//     A view of a teammate's workspace (the owner's window's, or another workspace teammate's
//     connection naming them, teammate-peer-view-request.ts) is one more device of theirs: its writes
//     land in their list, and its viewer is who acts (`viewedBy`).
//  5. Name and asker. A teammate is named by their share row's `name`, and every chat or turn they start
//     acts for them (`botShareAsker`).
//  6. Read marks. The host's read marks (a chat's unread, notification attention, a workspace's unread,
//     a thread's "new") are the owner's: a teammate's open or read never writes them, and none is read
//     out to them as theirs (`ownsHostReadMarks`, checked inside each writer on the reader it is handed).
import { DECLARED_RPC_CALLERS } from '../../runtime/rpc/callers/declared-rpc-callers.generated'
import type { HostWindowCondition } from '../../runtime/rpc/callers/rpc-method-callers'
import classes from '../../runtime/rpc/callers/teammate-method-classes.json'
import { z } from 'zod'
import { RUNTIME_NAVIGATION_TARGETS } from '../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { Bot } from '../../../shared/bot-types'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { botShareUsable } from '../../../shared/bots/sharing/bot-team-shares'
import { botHomeOfActsFor, type BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import type { BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'

// ── 1. Methods ──────────────────────────────────────────────────────────────────────────────────

/** `scoped`: acts on what its params name, as the owner's call would (only lists are kept to the
 *  agent's workspaces). `filtered`: a list or stream kept to the agent's workspaces. `own`: bound to the
 *  caller's own connection, uploads, subscriptions or device. `refused`: the owner's own host,
 *  accounts, settings or other workspaces. */
export type TeammateMethodClass = 'scoped' | 'filtered' | 'own' | 'refused'

const DECLARED_REACHABLE = Object.entries(DECLARED_RPC_CALLERS).flatMap(([name, { teammate }]) =>
  teammate === 'refused' ? [] : [{ name, ...teammate }]
)

const LISTED_CLASSES = ['scoped', 'filtered', 'own', 'refused'] as const
const CLASS_BY_METHOD: ReadonlyMap<string, TeammateMethodClass> = new Map([
  ...LISTED_CLASSES.flatMap((kind) => classes[kind].map((name) => [name, kind] as const)),
  ...Object.entries(DECLARED_RPC_CALLERS).map(
    ([name, { teammate }]) => [name, teammate === 'refused' ? teammate : teammate.class] as const
  )
])

export function teammateMethodClass(methodName: string): TeammateMethodClass {
  return CLASS_BY_METHOD.get(methodName) ?? 'refused'
}

/** Every agent method a teammate reaches, in one of two kinds, decided once at admission. Shared-agent
 *  only: held to the shared agent (any agent, webhook or chat it names must be that agent's, and no
 *  agent's token is taken). Account-wide: it would also change the owner's other agents (the Composio
 *  key, the Google app, an integration's default agent or link), so a teammate is refused. */
export const TEAMMATE_SHARED_AGENT_ONLY: ReadonlySet<string> = new Set(classes.sharedAgentOnly)
export const TEAMMATE_ACCOUNT_WIDE: ReadonlySet<string> = new Set(classes.accountWide)

const VIEW_OWNER_OWN_FACTS = new Set<string>(classes.viewOwnerWindow.ownFacts)
const VIEW_OWNER_QUIET_STREAMS = new Set<string>(classes.viewOwnerWindow.quietStreams)

/** How the owner's window view channel dispatches `methodName`: read-only host facts the window
 *  reads whatever workspace it shows, quiet streams unused by a device, or the teammate's device. */
export function teammateViewWindowMode(methodName: string): 'own-fact' | 'quiet-stream' | 'device' {
  if (VIEW_OWNER_OWN_FACTS.has(methodName)) {
    return 'own-fact'
  }
  if (VIEW_OWNER_QUIET_STREAMS.has(methodName)) {
    return 'quiet-stream'
  }
  return 'device'
}

// ── 3. Host window ──────────────────────────────────────────────────────────────────────────────

/** The caller, and which paired device hosts a browser page (undefined for a host page, null for
 *  an anonymous client-hosted page). */
export type HostWindowCaller = {
  pairedDeviceId?: string
  pageDeviceOf: (browserPageId: string) => string | null | undefined
  /** Whether a browser call lands in the caller's own list (`CallerTabLists.browserListOf`). */
  inOwnList?: boolean
}

// Each field on its own: a method whose key of the same name has another shape (agent.launch's
// `placement`) drops only that field, never the navigation or activation checks beside it.
const HostWindowParams = lazyZodSchema(() =>
  z.looseObject({
    navigation: z.enum(RUNTIME_NAVIGATION_TARGETS).optional().catch(undefined),
    activate: z.boolean().optional().catch(undefined),
    runHooks: z.boolean().optional().catch(undefined),
    focus: z.boolean().optional().catch(undefined),
    page: z.string().optional().catch(undefined),
    terminal: z.string().optional().catch(undefined),
    worktree: z.string().optional().catch(undefined),
    placement: z.looseObject({ kind: z.string() }).optional().catch(undefined)
  })
)
type HostWindowParams = z.infer<typeof HostWindowParams>

/** A page the caller's own computer hosts: pageless commands fall back to the host's active tab. */
function ownClientPage(params: HostWindowParams, caller: HostWindowCaller): boolean {
  const owner = params.page ? caller.pageDeviceOf(params.page) : undefined
  return caller.pairedDeviceId !== undefined && owner === caller.pairedDeviceId
}

/** Each condition: true when these params stay off the host's window. */
export const HOST_WINDOW_CONDITIONS: Record<
  HostWindowCondition,
  (params: HostWindowParams, caller: HostWindowCaller) => boolean
> = {
  // Without a client kind the create activates on the host unless it names the caller; running its
  // hooks activates it as `activate` does.
  activatesOnlyForCaller: (params) =>
    (params.activate !== true && params.runHooks !== true) || params.navigation === 'caller',
  // Omitted navigation publishes the reveal for every screen, the host's included.
  callerNavigation: (params) => params.navigation === 'caller',
  // A page on their computer; outside their own list (a shared one) it is picked for them alone.
  clientPlacement: (params, caller) =>
    params.placement?.kind === 'client' &&
    (caller.inOwnList === true || params.activate === false || params.navigation === 'caller'),
  ownClientPage,
  // A page they name: their computer's, or a host page (`ensureBrowserPageActive` wakes an
  // unmounted host tab hidden without changing host focus). Never a pageless command (the host's
  // active tab) or a page on another person's computer.
  ownOrShownHostPage: (params, caller) =>
    ownClientPage(params, caller) ||
    (params.page !== undefined && caller.pageDeviceOf(params.page) === undefined),
  // Their own list's selection, which no window shows (pages and indices both read that list).
  unfocusedInOwnList: (params, caller) =>
    params.focus !== true && (caller.inOwnList === true || ownClientPage(params, caller)),
  // A terminal they name, split without focus outside their own list (`selectsInList`); a pane-only
  // split names the window's own pane.
  namedTerminal: (params) => params.terminal !== undefined
}

const HOST_WINDOW_REFUSED = new Set(classes.hostWindow.refused)
const HOST_WINDOW_NONE = new Set([
  ...classes.hostWindow.none,
  ...DECLARED_REACHABLE.filter((method) => method.hostWindow === 'none').map(
    (method) => method.name
  )
])
const LISTED_CONDITIONAL = classes.hostWindow.conditional
// Typed by the JSON's own keys, so a condition no rule knows fails type checking.
const LISTED_CONDITIONS = Object.keys(LISTED_CONDITIONAL) as (keyof typeof LISTED_CONDITIONAL)[]
const CONDITION_OF = new Map<string, HostWindowCondition>([
  ...LISTED_CONDITIONS.flatMap((condition) =>
    LISTED_CONDITIONAL[condition].map((method) => [method, condition] as const)
  ),
  ...DECLARED_REACHABLE.flatMap(({ name, hostWindow }) =>
    hostWindow === 'none' ? [] : [[name, hostWindow] as const]
  )
])

/** The workspace a browser call names, whose list `inOwnList` is (`CallerTabLists.browserListOf`). */
export function browserTarget(rawParams: unknown): { worktree?: string } {
  const { worktree } = HostWindowParams.safeParse(rawParams).data ?? {}
  return worktree ? { worktree } : {}
}

export function reachesHostWindow(
  methodName: string,
  rawParams: unknown,
  caller: HostWindowCaller
): boolean {
  const params = HostWindowParams.safeParse(rawParams).data ?? {}
  // Any navigation but the caller's moves another screen: the host's, or every paired one's.
  if (params.navigation && params.navigation !== 'caller') {
    return true
  }
  if (HOST_WINDOW_NONE.has(methodName)) {
    return false
  }
  const condition = CONDITION_OF.get(methodName)
  // Refused, or not classified at all.
  return condition === undefined || HOST_WINDOW_REFUSED.has(methodName)
    ? true
    : !HOST_WINDOW_CONDITIONS[condition](params, caller)
}

// ── 4. Tabs ─────────────────────────────────────────────────────────────────────────────────────

/** A teammate, as their share device's scope names them. */
export type TabTeammate = { botId: string; accountId: string }
export type TeammateTabListKey = `teammate:${string}`
export type TabOwner = 'owner' | 'shared' | TeammateTabListKey

/** One tab list in a workspace: the host's (`holder` undefined) or a teammate's own. `holder` is read
 *  from the stamp on the terminal's or page's record, never chosen by a caller, and is required so
 *  no change can name a workspace alone. */
export type TabListRef = {
  readonly workspaceId: string
  readonly holder: TeammateTabListKey | undefined
}

export function teammateTabListKey(teammate: TabTeammate): TeammateTabListKey {
  // Encoded so no bot id and account id pair spells another's.
  return `teammate:${encodeURIComponent(teammate.botId)}:${encodeURIComponent(teammate.accountId)}`
}

/** The teammate a list key names (`teammateTabListKey`'s inverse). */
export function tabListTeammate(key: TeammateTabListKey): TabTeammate {
  const [, botId = '', accountId = ''] = key.split(':')
  return { botId: decodeURIComponent(botId), accountId: decodeURIComponent(accountId) }
}

export function isTeammateTabList(owner: string): owner is TeammateTabListKey {
  return owner.startsWith('teammate:')
}

/** Whose tab list a caller reads and writes in a workspace; see rule 4. `teammate` is null for the
 *  host's window, the owner's devices, the CLI and anyone else who is not a share's teammate. */
export function tabOwnerOf(
  worktreeId: string,
  teammate: TabTeammate | null,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[]
): TabOwner {
  const home = bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId)
  if (!home) {
    return 'shared'
  }
  return teammate && teammate.botId === home.id ? teammateTabListKey(teammate) : 'owner'
}

/** Who a Home tab write is for. It is always named by the writer, from one of two sources:
 *  - a user action: the caller's scope, read at the RPC handler (`callerTabPerson`);
 *  - a system write about a chat: the chat's stamp, whom it was created for
 *    (`chatTabPerson`, read from its acts-for record, which is written once when the chat starts).
 *  A host terminal's or the host's saved tabs are the owner's (`HOST_STATE_PERSON`). */
export type TabPerson = 'owner' | TeammateTabListKey

/** The writes the host's own state makes: its terminals, its saved tabs. */
export const HOST_STATE_PERSON: TabPerson = 'owner'

/** Rule 3: whether a person's new tab is selected in the list it lands in, which every screen of
 *  that list's holder shows: only when it is their own list (the owner's host list, a teammate's own
 *  in their Home). In anyone else's (a worker workspace's, a viewed person's) only their own device
 *  picks it. */
export function selectsInList(
  scope: RpcCallerScope | undefined,
  list: 'host' | TeammateTabListKey
): boolean {
  return scope?.kind !== 'bot-share'
    ? list === 'host'
    : scope.viewedBy === undefined && list === teammateTabListKey(scope)
}

/** Rule 3: a split focuses its new pane only in the caller's own list; in anyone else's (a teammate's
 *  in a worker workspace or a viewed list) it opens beside, focusing nothing. */
export function splitFocuses(
  runtime: {
    callerTabLists: { terminalHolderOf(handle: string): TeammateTabListKey | undefined }
  },
  scope: RpcCallerScope | undefined,
  params: { terminal?: string }
): boolean {
  return selectsInList(
    scope,
    runtime.callerTabLists.terminalHolderOf(params.terminal ?? '') ?? 'host'
  )
}

export function callerTabPerson(scope: RpcCallerScope | undefined): TabPerson {
  return scope?.kind === 'bot-share' && !scope.viewsOwnerList ? teammateTabListKey(scope) : 'owner'
}

/** Whom a new chat's tab is for, named by its creator before the chat exists: a person, or no one
 *  (no tab row in any list) when the creator cannot say whose it is. Never read back from the chat. */
export type NewChatTabPerson = TabPerson | 'no-one'

/** A bot chat's person, from whom it acts for: the teammate it acts for alone, else the owner. */
export function actsForTabPerson(
  bot: Pick<Bot, 'id' | 'shares'>,
  actsFor: readonly BotRequestAsker[]
): TabPerson {
  return botHomeTabPerson(bot.id, botHomeOfActsFor(bot, actsFor))
}

/** The person whose Home of an agent a chat falls under. */
export function botHomeTabPerson(botId: string, of: BotHomeOf): TabPerson {
  return of === 'owner' ? 'owner' : teammateTabListKey({ botId, accountId: of.accountId })
}

/** The list a person's write lands in: their own in their agent's Home, the host's (the owner's,
 *  or a worker workspace's one shared list) everywhere else. */
export function homeTabListOf(
  person: TabPerson,
  worktreeId: string,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[]
): 'host' | TeammateTabListKey {
  if (person === 'owner') {
    return 'host'
  }
  const home = bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId)
  return home && person.startsWith(teammateTabListKey({ botId: home.id, accountId: '' }))
    ? person
    : 'host'
}

const homeTabWriters = (homeTabs: 'hostList' | 'ownWorkspace'): ReadonlySet<string> =>
  new Set([
    ...classes.homeTabs[homeTabs],
    ...DECLARED_REACHABLE.filter((method) => method.homeTabs === homeTabs).map(
      (method) => method.name
    )
  ])
const HOME_TAB_HOST_LIST = homeTabWriters('hostList')
const HOME_TAB_OWN_WORKSPACE = homeTabWriters('ownWorkspace')

/** Rule 4: a call that writes the host's tab list of a workspace, refused in a teammate's own Home. */
export function writesHostTabList(methodName: string): boolean {
  return HOME_TAB_HOST_LIST.has(methodName)
}

/** Rule 3: a call that writes the tab list of the workspace it names (in a teammate's own Home, their
 *  own workspace's); naming none, the host's window would pick one, so a teammate's is refused. */
export function writesNamedTabList(methodName: string): boolean {
  return HOME_TAB_HOST_LIST.has(methodName) || HOME_TAB_OWN_WORKSPACE.has(methodName)
}

/** A tab list read names: `'owner'` or a teammate by account. Absent, the caller's own (`tabOwnerOf`). */
export type TabListPerson = 'owner' | { accountId: string }

/** The list a read of `person`'s tabs names in a workspace: the host's for the owner, a teammate's own
 *  in the Home of an agent shared with them, unless they declined. Null for anyone else: a teammate
 *  has no list outside that Home, and the caller is refused rather than shown another list under
 *  their name. */
export function viewedTabListOf(
  worktreeId: string,
  person: TabListPerson,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): 'host' | TeammateTabListKey | null {
  if (person === 'owner') {
    return 'host'
  }
  const home = bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId)
  const shared = home?.shares?.some(
    (share) =>
      share.kind === 'account' && share.accountId === person.accountId && botShareUsable(share)
  )
  return home && shared ? teammateTabListKey({ botId: home.id, accountId: person.accountId }) : null
}

// ── 6. Read marks ───────────────────────────────────────────────────────────────────────────────

/** Whether a caller's reads write, and read, the host's read marks: the owner's devices only. */
export function ownsHostReadMarks(scope: RpcCallerScope | undefined): boolean {
  return scope?.kind !== 'bot-share'
}

/** The client the host's unread verdicts go to: an owner's device reading its own list; a watched
 *  list goes as it is. */
export function unreadVerdictClient<K>(
  scope: RpcCallerScope | undefined,
  clientKind: K,
  watching: boolean
): K | undefined {
  return !watching && ownsHostReadMarks(scope) ? clientKind : undefined
}
