import { dirname } from 'node:path'
import * as folders from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import * as sessions from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { resumeAccountErrors } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { claudeProfileHomeAccountId } from '../../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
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

/** Conversations a person is continuing on the selected account, until that start ends. */
const continuing = new Map<string, string | null>()

export const continuesOnSelected = (sessionId: string): boolean => continuing.has(sessionId)

function transcriptOwner(router: ClaudeProfileRouter, path: string | undefined) {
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

/** The account a conversation runs on: the one a person just chose, or its own. */
export async function ownerOf(
  router: ClaudeProfileRouter,
  runtime: OrcaRuntimeService | undefined,
  session: sessions.AgentProviderSessionMetadata
) {
  const chosen = continuing.get(session.id)
  if (chosen !== undefined) {
    return chosen
  }
  const rows = runtime?.getAgentRowsForProviderSession('claude', session) ?? []
  const owners = new Set<string | null | undefined>()
  if (rows.length && runtime) {
    const terminal = runtime.getAutomaticSwitchRuntime().adapters.get('claude')?.terminal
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
  return owners.size
    ? owners.size === 1
      ? [...owners][0]
      : undefined
    : transcriptOwner(router, session.transcriptPath)
}

/** The kept account of a pane's Claude conversation, from the pane's own row or saved resume. */
export async function keptPaneChat(runtime: OrcaRuntimeService, paneKey: string) {
  const router = manualAccountMovesEnabled('claude') && getClaudeProfileRouter()
  const row = runtime
    .getAgentStatusRowsForPane(paneKey)
    .find((found) => found.agentType === 'claude' && found.providerSession && !found.connectionId)
  const saved = savedResumeRecord(runtime.requireStore(), paneKey)
  const session = sessions.normalizeAgentProviderSession(
    row?.providerSession ??
      (saved?.agent === 'claude' && !saved.connectionId ? saved.providerSession : undefined)
  )
  if (!router || !router.hostSelection().hostPick?.keep || !session) {
    return
  }
  const terminalOwner = await ownerOf(router, runtime, session)
  const chat = terminalOwner !== undefined && claudeChatAccount({ terminalOwner })
  const failed = row?.mainAgent?.outcome === 'failure' ? row.mainAgent : undefined
  return chat
    ? {
        chat,
        session,
        reportedAt:
          failed?.failure?.error === 'authentication_failed'
            ? (failed.stateStartedAt ?? row?.stateStartedAt)
            : undefined
      }
    : undefined
}

/** Runs the pane's ordinary start with this conversation on `accountId`; its transcript then names it. */
export async function continueOnAccount<T>(
  sessionId: string,
  accountId: string | null,
  start: () => Promise<T>
): Promise<T> {
  continuing.set(sessionId, accountId)
  try {
    return await start()
  } finally {
    continuing.delete(sessionId)
  }
}
