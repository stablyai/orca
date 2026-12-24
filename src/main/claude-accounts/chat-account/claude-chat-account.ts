// Which Claude account a chat runs on and which holds its history, read before the first message.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  AgentSessionClaudeAccount,
  AgentSessionClaudeAccountName,
  AgentSessionClaudeAccountRef,
  AgentSessionClaudePin
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-claude-account'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { dirname } from 'node:path'
import { activeProviderContext } from '../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { pendingAgentSessionRewindFork } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { claudeProviderHandleLeafUuid } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import {
  claudeLastLaunchedHome,
  claudeTranscriptExists,
  claudeTranscriptHomeElsewhere
} from '../../claude/structured/launch/claude-structured-launch-home'
import {
  claudeStateFileAsync,
  isSameClaudeLogin,
  readClaudeFolderLoginAsync,
  type ClaudeFolderLogin
} from '../sign-in/claude-account-folder'
import type { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'

export type ClaudeChatAccountRouter = Pick<
  ClaudeProfileRouter,
  'accountHome' | 'accountHomes' | 'systemDefaultHome' | 'userConfigDir' | 'userHome'
>

export type ClaudeChatAccountInput = {
  record: Pick<
    AgentSessionRecord,
    'providerHandleChain' | 'providerContextBoundary' | 'rewind' | 'launchedAccount'
  >
  router: ClaudeChatAccountRouter
  settings: Partial<Pick<GlobalSettings, 'claudeManagedAccounts' | 'managedAccountDisplayNames'>>
  /** The folder the chat's next start runs from, after its `--account`, bot pin and the host
   *  selection (the host's `launchAccountHome`). */
  launchHome: string
  /** The folder the chat was created under; the refusal also looks there. */
  recordHome: string
  /** The account that launch names (pin or selection), preferred when System default holds it. */
  launchAccountId?: string | null
  /** The launch is pinned (`--account` or its bot's account): the host selection can't move it. */
  pinned?: boolean
  hasTranscript?: typeof claudeTranscriptExists
  /** The login a non-managed folder holds; `configDir` undefined is the user's default folder. */
  folderLogin?: (configDir: string | undefined) => Promise<ClaudeFolderLogin | null>
}

const samePath = (left: string, right: string): boolean =>
  normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)

/** The chat's pin as the answer carries it; `saved` turns false once its account was removed. */
export function claudeChatPinAnswer(
  settings: Pick<ClaudeChatAccountInput['settings'], 'claudeManagedAccounts'>,
  accountId: string | null | undefined
): { pin?: AgentSessionClaudePin } {
  const saved = settings.claudeManagedAccounts?.some(
    (account) => account.id === accountId && account.managedAuthRuntime !== 'wsl'
  )
  return accountId ? { pin: { accountId, saved: saved === true } } : {}
}

export async function readClaudeChatAccount(
  input: ClaudeChatAccountInput
): Promise<AgentSessionClaudeAccount> {
  const { router, settings, launchHome } = input
  const accounts = (settings.claudeManagedAccounts ?? []).filter(
    (account) => account.managedAuthRuntime !== 'wsl'
  )
  const pin = claudeChatPinAnswer(settings, input.pinned ? input.launchAccountId : null)
  if (accounts.length === 0) {
    return { status: 'none', ...pin }
  }
  const name = (account: ClaudeManagedAccount): AgentSessionClaudeAccountName => {
    const displayName = getManagedAccountDisplayName(
      settings.managedAccountDisplayNames,
      'claude',
      account.id
    )
    return { accountId: account.id, email: account.email, ...(displayName ? { displayName } : {}) }
  }
  const folderLogin =
    input.folderLogin ??
    ((configDir: string | undefined) =>
      claudeStateFileAsync(configDir, router.userHome).then(readClaudeFolderLoginAsync))
  // Every saved account's folder sits in one profiles folder; one left there has lost its account.
  const profilesRoot = dirname(dirname(router.accountHome(accounts[0].id)))
  const accountAt = async (home: string): Promise<AgentSessionClaudeAccountRef> => {
    const managed = accounts.find((account) => samePath(router.accountHome(account.id), home))
    if (managed) {
      return { kind: 'managed', ...name(managed) }
    }
    if (samePath(dirname(dirname(home)), profilesRoot)) {
      return { kind: 'other' }
    }
    // Anything else is the System default route: the default folder or a configured one.
    const configDir = samePath(router.systemDefaultHome(), home) ? router.userConfigDir() : home
    const login = await folderLogin(configDir).catch(() => null)
    // The launch's own account first: two saved accounts may share one login.
    const ordered = [...accounts].sort(
      (left, right) =>
        Number(right.id === input.launchAccountId) - Number(left.id === input.launchAccountId)
    )
    const signedInAs = login && ordered.find((account) => isSameClaudeLogin(account, login))
    return signedInAs ? { kind: 'system', signedInAs: name(signedInAs) } : { kind: 'system' }
  }

  const runsOn = await accountAt(launchHome)
  const active = activeProviderContext(input.record)
  const head = active.head?.handle ?? null
  if (!head) {
    return { status: 'ok', runsOn, history: null, mismatch: false, ...pin }
  }
  const hasTranscript = input.hasTranscript ?? claudeTranscriptExists
  // The launch's own inputs (claude-structured-launch-resolution): a pending rewind starts its fork.
  const fork = pendingAgentSessionRewindFork(input.record.rewind, head.nativeId)
  const providerSessionId = fork ? fork.sessionId : head.nativeId
  const continuesChain = head.nativeId === providerSessionId
  const origin = active.handleChain.findLast((link) => link.origin !== 'resumed')?.origin
  const resumes =
    continuesChain && (claudeProviderHandleLeafUuid(head) !== null || origin === 'adopted')
  if (await hasTranscript({ providerSessionId, claudeConfigDir: launchHome })) {
    return { status: 'ok', runsOn, history: runsOn, mismatch: false, ...pin }
  }
  // The same facts `claudeLaunchResumesTranscript` refuses a send on: a resume leaf or an adopted
  // chat whose transcript is in another folder, or a rewind fork whose source is.
  const launchedHome = claudeLastLaunchedHome(input.record)
  const elsewhere = (sessionId: string) =>
    claudeTranscriptHomeElsewhere({
      router,
      providerSessionId: sessionId,
      claudeConfigDir: launchHome,
      recordHome: input.recordHome,
      ...(launchedHome ? { launchedHome } : {}),
      hasTranscript
    })
  const source = fork?.throughEntryId ? fork.sourceSessionId : null
  // The fork's own transcript first: once materialized it holds the rewound history, so it names
  // the account to continue on even while its source sits in yet another one.
  const ownHome = await elsewhere(providerSessionId)
  const sourceHere =
    source !== null &&
    (await hasTranscript({ providerSessionId: source, claudeConfigDir: launchHome }))
  const sourceHome = source && !sourceHere ? await elsewhere(source) : null
  const historyHome = ownHome ?? sourceHome
  return {
    status: 'ok',
    runsOn,
    history: historyHome ? await accountAt(historyHome) : null,
    mismatch: sourceHome !== null || (ownHome !== null && resumes),
    ...pin
  }
}
