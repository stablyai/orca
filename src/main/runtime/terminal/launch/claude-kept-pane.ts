import { dirname } from 'node:path'
import * as folders from '#shared/agent-accounts/claude/claude-pane-account-folder'
import * as sessions from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  isResumeAccountFailure,
  resumeAccountErrors
} from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { claudeProfileHomeAccountId } from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeAuthFailureKind } from '../../../claude/structured/journal/claude-auth-error-classification'
import { claudeChatAccount } from '../../../claude/structured/launch/claude-chat-account'
import { savedResumeRecord } from '../../../pty/host-env/saved-resume-record'
import { manualAccountMovesEnabled } from '../../agent-session/launch/structured-agent-account-route'
import type { OrcaRuntimeService } from '../../orca-runtime'

type Reason = keyof typeof resumeAccountErrors

export class ClaudeResumeAccountError extends Error {
  constructor(readonly reason: Reason) {
    super(resumeAccountErrors[reason])
  }
}

/** What one press or one proven sign-in names: this pane's conversation, on this account. */
export type NamedPaneStart = {
  sessionId: string
  accountId: string | null
  /** Named because it is the selected one, so another selection ends it. */
  selected: boolean
}

/** Named starts by pane, until each ends. Nothing else may start such a pane meanwhile. */
const named = new Map<string, { start: NamedPaneStart; done: Promise<unknown> }>()

export const namedPaneStart = (paneKey: string | null | undefined): NamedPaneStart | undefined =>
  paneKey ? named.get(paneKey)?.start : undefined

export function transcriptOwner(router: ClaudeProfileRouter, path: string | undefined) {
  const dir = folders.claudeTranscriptConfigDir(path)
  if (!dir) {
    return
  }
  const id = claudeProfileHomeAccountId(dirname(dirname(router.pointerPath)), dir)
  const matches = router.savedAccounts().filter((row) => {
    const folder = folders.resolveClaudePaneFolder(path, [row], undefined, process.platform)
    return row.managedAuthRuntime !== 'wsl' && (row.id === id || folder?.kind === 'account')
  })
  if (matches.length > 1) {
    return
  }
  const system =
    folders.claudeConfigFolderKey(dir) === folders.claudeConfigFolderKey(router.systemDefaultHome())
  return matches[0]?.id ?? id ?? (system ? null : undefined)
}

export async function ownerOf(
  router: ClaudeProfileRouter,
  runtime: OrcaRuntimeService | undefined,
  session: sessions.AgentProviderSessionMetadata
) {
  const rows = runtime?.parts.agents.getAgentRowsForProviderSession('claude', session) ?? []
  const owners = new Set<string | null | undefined>()
  if (rows.length && runtime) {
    const { adapters } = runtime.parts.usageLimits.getAutomaticSwitchRuntime()
    const terminal = adapters.get('claude')?.terminal
    if ((await terminal?.warm?.()) === false) {
      throw new ClaudeResumeAccountError('cannot_check')
    }
    for (const row of rows) {
      if (row.connectionId || row.structuredHost || row.providerSession?.id !== session.id) {
        continue
      }
      const pane = terminal?.paneForKey?.(row.paneKey)
      const identity =
        pane?.session?.id === session.id
          ? pane
          : row.paneSleep && {
              paneKey: row.paneKey,
              pty: { ...row.paneSleep, incarnationId: row.paneSleep.incarnationId ?? null },
              session: row.providerSession
            }
      const path = identity?.session?.transcriptPath ?? row.providerSession.transcriptPath
      const known = identity && terminal?.resumePaneAccount?.(identity)
      owners.add(known === undefined ? transcriptOwner(router, path) : known)
    }
  }
  owners.delete(undefined)
  if (owners.size > 1) {
    throw new ClaudeResumeAccountError('cannot_check')
  }
  return owners.size ? [...owners][0] : transcriptOwner(router, session.transcriptPath)
}

/** The kept account of a pane's Claude conversation, and what stopped it there. */
export async function keptPaneChat(runtime: OrcaRuntimeService, paneKey: string) {
  const router = manualAccountMovesEnabled('claude') && getClaudeProfileRouter()
  if (!router || !router.hostSelection().hostPick?.keep) {
    return
  }
  const rows = runtime.parts.agents
    .getAgentStatusRowsForPane(paneKey)
    .filter((found) => found.agentType === 'claude' && found.providerSession)
  // Two conversations on one pane, or one on another computer, are nobody's to judge here.
  const [row] = rows
  if (rows.length > 1 || row?.connectionId) {
    return
  }
  const saved = savedResumeRecord(runtime.parts.host.requireStore(), paneKey)
  const session = sessions.normalizeAgentProviderSession(
    row?.providerSession ??
      (saved?.agent === 'claude' && !saved.connectionId ? saved.providerSession : undefined)
  )
  const terminalOwner = session && (await ownerOf(router, runtime, session))
  const chat = terminalOwner !== undefined && claudeChatAccount({ terminalOwner })
  if (!session || !chat) {
    return
  }
  // Read last: a start that began meanwhile is no longer refused.
  const start = runtime.parts.records.paneStarts.startStatuses.peek(paneKey)
  const { outcome, failure } = row?.mainAgent ?? {}
  return {
    chat,
    session,
    refused: start?.status === 'failed' && isResumeAccountFailure(start.reason),
    loginFailed:
      outcome === 'failure' &&
      failure?.error === 'authentication_failed' &&
      // Which login its shell gave it is unknown, so an answered 401 proves nothing.
      claudeAuthFailureKind({}, failure.message ?? '', true) === 'notSignedIn'
  }
}

/** Runs the pane's ordinary start pinned to what `start` names, once for everyone who asks for it. */
export function startNamedPane<T>(
  paneKey: string,
  start: NamedPaneStart,
  run: () => Promise<T>
): Promise<T> {
  // Named before the start begins, so no step of it can miss the pin.
  const done = Promise.resolve()
    .then(run)
    .finally(() => named.delete(paneKey))
  named.set(paneKey, { start, done })
  return done
}

/** The same start already under way, false for another one, undefined for none. */
export function joinNamedPane(
  paneKey: string,
  { sessionId, accountId }: Pick<NamedPaneStart, 'sessionId' | 'accountId'>
): Promise<unknown> | false | undefined {
  const running = named.get(paneKey)
  return (
    running &&
    running.start.sessionId === sessionId &&
    running.start.accountId === accountId &&
    running.done
  )
}

/** Runs a move of a pane to the account a person just picked, which Keep would undo at its restart. */
export function movePickedPane<T>(
  paneKey: string,
  start: Omit<NamedPaneStart, 'selected'>,
  run: () => Promise<T>
): Promise<T> {
  const keeps =
    manualAccountMovesEnabled('claude') && getClaudeProfileRouter()?.hostSelection().hostPick?.keep
  return keeps ? startNamedPane(paneKey, { ...start, selected: true }, run) : run()
}
