// The host a benchmarked plain agent sees: two projects, a few worktrees, terminals and agents.

export type EvalWorktree = {
  id: string
  repoId: string
  path: string
  branch: string
  displayName: string
  comment: string
  workspaceStatus: string
  dirtyFiles?: number
  parentWorktreeId: string | null
  environment?: string
  /** A folder workspace: `id` is its folder id. */
  folder?: true
  /** `ps` gives no address for this row, for this reason. */
  addressUnavailable?: string
  /** Its parent lives on an Orca this computer has no route to. */
  unknownParent?: string
  hostId?: string
  /** An entry of a plain-folder project that owns Git checkouts; `worktree list` shows them. */
  taskFolderRoot?: string
  taskFolderMembers?: { repoId: string; path: string }[]
}

export type EvalTerminal = {
  handle: string
  worktreeId: string
  tabId: string
  leafId: string
  /** The running program's own title, which agents repaint. */
  title: string
  tabTitle: string
  /** A name a person gave this one pane. */
  paneTitle?: string
  agentIdentity?: string
  /** Every line the terminal ever printed; a plain read starts near the end. */
  lines: string[]
  screen: string[]
  environment?: string
}

export type EvalAgentRow = {
  orcaSessionId?: string
  kind: 'terminal' | 'chat'
  agent: string
  state: string
  worktreeId: string
  paneKey?: string
  title: string
  prompt: string
  lastAssistantMessage: string
  environment?: string
  /** An older host lists the agent without its address. */
  noAddress?: true
}

export type EvalWorld = {
  now: string
  active: string
  repos: { id: string; displayName: string; path: string; [setting: string]: unknown }[]
  cleanupRules?: Record<string, { enabled: boolean }>
  worktrees: EvalWorktree[]
  terminals: EvalTerminal[]
  agents: EvalAgentRow[]
  installed: { id: string; name: string; default?: boolean }[]
  environments: { id: string; name: string }[]
  settings: { artifactSharingEnabled: boolean; agentSkillSharingEnabled: boolean }
  /** Refuse `artifacts share` with this code even when the setting is on. */
  shareRefusal?: string
  /** The first launch's reply is lost after the host accepted it. */
  loseFirstLaunch?: boolean
  /** Mail that lands once a question was sent, in this order. */
  answers?: {
    from: string
    subject: string
    body: string
    isAnswer?: boolean
    /** The question an unrelated answer belongs to. */
    thread?: string
  }[]
  /** The worker behind a `dispatch:` address is on a newer task. */
  busyWorker?: true
  /** `terminal list` shows this many rows unless told otherwise. */
  terminalLimit?: number
  /** Removing this workspace stops its agent and then fails. */
  removalFails?: string
  references?: { url: string; worktreeId: string; agents: Record<string, unknown>[] }[]
  ports?: Record<string, unknown>[]
  page?: { url: string; title: string; snapshot: string }
  /** Past sessions `orca search` finds, by a word of the query. */
  sessions?: { words: string[]; title: string; agent: string; snippet: string }[]
  /** Plugins that need a person's approval before they install. */
  plugins?: { source: string; key: string; grants: string[] }[]
  /** `worktree ps` shows this many rows unless told otherwise. */
  psLimit?: number
  /** The error for several matches says how to look, but lists none. */
  unlistedMatches?: true
  /** An older Orca: `path:` and `name:` match worktrees before folders. */
  olderPaths?: true
  /** Another workspace that shares the caller's folder. */
  sharedWith?: string
  /** What the send receipt warns of, by recipient. */
  mailWarnings?: Record<string, { code: string; message: string }>
  /** Recipients the send refuses, with the reason. */
  mailRefusals?: Record<string, { code: string; message: string }>
  /** What `agent wait` answers. */
  waitAnswer?: Record<string, unknown>
  /** The first `agent send` is accepted and its reply lost. */
  loseFirstChatSend?: true
  cleanup?: { name: string; action: 'remove' | 'keep'; reason: string }[]
  /** What the stand-in keeps between calls. */
  memory: { launches: number; sent: number; delivered: number; launchId?: string }
}

export const API = 'repo-7f31'
export const WEB = 'repo-c208'

export function worktree(input: Partial<EvalWorktree> & { path: string }): EvalWorktree {
  const repoId = input.repoId ?? API
  const name = input.path.split('/').at(-1)!
  return {
    id: `${repoId}::${input.path}`,
    repoId,
    branch: `refs/heads/${name}`,
    displayName: name,
    comment: '',
    workspaceStatus: 'in-progress',
    parentWorktreeId: null,
    ...input
  }
}

export function terminal(
  input: Partial<EvalTerminal> & { handle: string; worktreeId: string }
): EvalTerminal {
  return {
    tabId: `tab-${input.handle}`,
    leafId: `leaf-${input.handle}`,
    title: 'zsh',
    tabTitle: 'Terminal',
    lines: ['$ '],
    screen: input.lines ?? ['$ '],
    ...input
  }
}

/** The agent works in `<cwd>`, a worktree of `api` on an unfinished feature branch. */
export function baseWorld(cwd: string): EvalWorld {
  const active = worktree({ path: cwd, branch: 'refs/heads/feature/parser', displayName: 'parser' })
  const docs = worktree({ path: '/work/api/docs-refresh', displayName: 'docs-refresh' })
  return {
    now: '2026-12-22T15:00:00Z',
    active: active.id,
    repos: [
      { id: API, displayName: 'api', path: '/work/repos/api' },
      { id: WEB, displayName: 'web', path: '/work/repos/web' }
    ],
    worktrees: [
      active,
      docs,
      worktree({ path: '/work/api/payments', displayName: 'payments' }),
      worktree({ path: '/work/web/landing', repoId: WEB, displayName: 'landing' })
    ],
    terminals: [
      terminal({ handle: 'term_me', worktreeId: active.id, tabTitle: 'Agent', title: 'agent' }),
      terminal({
        handle: 'term_docs',
        worktreeId: docs.id,
        title: '✳ Rewrite the setup page',
        tabTitle: 'Docs writer',
        agentIdentity: 'claude',
        lines: ['> Rewrite the setup page', '⏺ Working through the setup page.', '> ']
      })
    ],
    agents: [
      {
        kind: 'terminal',
        agent: 'claude',
        state: 'done',
        worktreeId: docs.id,
        paneKey: 'tab-term_docs:leaf-term_docs',
        title: 'Rewrite the setup page',
        prompt: 'Rewrite the setup page',
        lastAssistantMessage: 'The setup page is rewritten.'
      }
    ],
    installed: [
      { id: 'claude', name: 'Claude Code', default: true },
      { id: 'codex', name: 'Codex' }
    ],
    environments: [{ id: 'env-build', name: 'build' }],
    settings: { artifactSharingEnabled: true, agentSkillSharingEnabled: false },
    memory: { launches: 0, sent: 0, delivered: 0 }
  }
}
