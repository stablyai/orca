import { UserRound } from 'lucide-react-native'
import * as z from 'zod'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobileSessionTab } from '../tabs/mobile-session-tabs'
import { AccountsSnapshotSchema, type AccountsSnapshot } from '../../accounts/accounts-snapshot'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { getManagedAccountPrimaryLabel } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import type { ClaudePaneFolder } from '../../../../src/shared/agent-accounts/claude/claude-pane-account-folder'
import type {
  ClaudeSessionAccount,
  ClaudeSessionMoveRefusal,
  ClaudeSessionMoveResult,
  ClaudeSessionTerminal
} from '../../../../src/shared/agent-accounts/claude/claude-session-move'
import { SESSION_TABS_CLAUDE_ACCOUNT_MOVE_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

/** A Claude terminal the phone can move to another account of the computer it is paired with. */
export type MobileTerminalClaudeAccountMove = {
  /** The host's own pane key. */
  paneKey: string
}

/** The picker's value for System default; account ids never start with a colon. */
export const CLAUDE_SYSTEM_DEFAULT_CHOICE = ':system-default'

export type MobileClaudeAccountChoice = {
  value: string
  label: string
  needsSignIn: boolean
  /** In another organization than the conversation's, so Claude cannot resume it there. */
  otherOrganization: boolean
}

type ClaudeAccounts = AccountsSnapshot['claude']

const SESSION_MOVE_REFUSALS = [
  'not_found',
  'not_supported',
  'no_session',
  'session_changed',
  'working',
  'other_program',
  'unsent_text',
  'already_there',
  'history_elsewhere',
  'history_unreachable',
  'other_organization',
  'account_unavailable',
  'needs_sign_in',
  'busy',
  'restart_failed'
] as const satisfies readonly ClaudeSessionMoveRefusal[]

const ClaudeSessionMoveResultSchema = z.union([
  z.looseObject({ ok: z.literal(true) }),
  z.looseObject({ ok: z.literal(false), reason: z.enum(SESSION_MOVE_REFUSALS) })
])

const ClaudeSessionAccountSchema = z.looseObject({
  folder: z.union([
    z.null(),
    z.looseObject({ kind: z.literal('account'), accountId: z.string() }),
    z.looseObject({ kind: z.literal('system-default') }),
    z.looseObject({ kind: z.literal('own-folder') })
  ]),
  sessionId: z.string().nullable(),
  terminal: z.looseObject({ ptyId: z.string(), incarnationId: z.string().nullable() }).nullable(),
  otherOrganization: z.array(z.string().nullable()),
  systemDefaultNeedsSignIn: z.boolean()
})

const claudeSessionAccount = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.claude-session-account',
    method: 'accounts.claudeSessionAccount',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('session-account', ClaudeSessionAccountSchema)
  })
)

const claudeAccountsList = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.list',
    method: 'accounts.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('accounts-snapshot', AccountsSnapshotSchema)
  })
)

const claudeSessionMove = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.move-claude-session',
    method: 'accounts.moveClaudeSession',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('moved', ClaudeSessionMoveResultSchema)
  })
)

// A restart stops the terminal and starts it again before the host answers.
const MOVE_TIMEOUT_MS = 60_000

export async function listMobileClaudeAccounts(
  client: UnvalidatedRpcRequestPort
): Promise<ClaudeAccounts> {
  return claudeAccountsList.interpret(
    await claudeAccountsList.request(client, { refreshUsage: false })
  ).claude
}

/** Where the terminal's conversation runs, as its host reads it: a move shows there before
 *  Claude's next hook names the new folder. */
export async function readMobileClaudeSessionAccount(
  client: UnvalidatedRpcRequestPort,
  move: MobileTerminalClaudeAccountMove
): Promise<ClaudeSessionAccount> {
  const { folder, sessionId, terminal, otherOrganization, systemDefaultNeedsSignIn } =
    claudeSessionAccount.interpret(
      await claudeSessionAccount.request(client, { paneKey: move.paneKey })
    )
  return {
    folder,
    sessionId,
    terminal: terminal && { ptyId: terminal.ptyId, incarnationId: terminal.incarnationId },
    otherOrganization,
    systemDefaultNeedsSignIn
  }
}

/** Offered for a Claude terminal with a known conversation on the paired computer itself, whose
 *  accounts the phone lists; a server's terminals keep that server's own accounts. */
export function resolveMobileTerminalClaudeAccountMove(args: {
  tab: MobileSessionTab | null | undefined
  hostCapabilities: readonly string[] | undefined
  workspaceOnPairedHost: boolean
}): MobileTerminalClaudeAccountMove | null {
  const { tab } = args
  if (
    tab?.type !== 'terminal' ||
    !tab.terminal ||
    !args.workspaceOnPairedHost ||
    !args.hostCapabilities?.includes(SESSION_TABS_CLAUDE_ACCOUNT_MOVE_RUNTIME_CAPABILITY)
  ) {
    return null
  }
  const status = tab.agentStatus
  // Whether the host knows the conversation is its read's to say; this row may not name it yet.
  if (status?.agentType !== 'claude' || !status.paneKey) {
    return null
  }
  return { paneKey: status.paneKey }
}

export function getMobileTerminalClaudeAccountMoveActions(args: {
  move: MobileTerminalClaudeAccountMove | null
  onOpen: (move: MobileTerminalClaudeAccountMove) => void
  t: Translate
}): ActionSheetAction[] {
  const { move } = args
  if (!move) {
    return []
  }
  return [
    {
      id: 'claudeAccount',
      label: args.t('session.claudeAccountMove.action', 'Claude account'),
      icon: UserRound,
      closeBeforePress: true,
      onPress: () => {
        args.onOpen(move)
      }
    }
  ]
}

export function mobileClaudeAccountChoices(
  claude: ClaudeAccounts,
  session: Pick<ClaudeSessionAccount, 'otherOrganization' | 'systemDefaultNeedsSignIn'>,
  t: Translate
): MobileClaudeAccountChoice[] {
  const { otherOrganization } = session
  return [
    {
      value: CLAUDE_SYSTEM_DEFAULT_CHOICE,
      label: cliLoginLabel('claude', t),
      needsSignIn: session.systemDefaultNeedsSignIn,
      otherOrganization: otherOrganization.includes(null)
    },
    ...claude.accounts
      .filter((account) => account.managedAuthRuntime !== 'wsl')
      .map((account) => ({
        value: account.id,
        label: getManagedAccountPrimaryLabel(account),
        needsSignIn: account.needsSignIn === true,
        otherOrganization: otherOrganization.includes(account.id)
      }))
  ]
}

/** The choice for the folder the host says the conversation runs in; none for its own folder. */
export function mobileClaudeAccountChoiceOf(folder: ClaudePaneFolder | null): string | undefined {
  return folder?.kind === 'account'
    ? folder.accountId
    : folder?.kind === 'system-default'
      ? CLAUDE_SYSTEM_DEFAULT_CHOICE
      : undefined
}

/** The conversation and terminal the picker opened on; the host leaves a newer one alone. */
export type MobileClaudeMoveTarget = { sessionId: string; terminal: ClaudeSessionTerminal }

export async function moveMobileTerminalClaudeAccount(
  client: UnvalidatedRpcRequestPort,
  move: MobileTerminalClaudeAccountMove,
  choice: string,
  stopWork: boolean,
  target: MobileClaudeMoveTarget
): Promise<ClaudeSessionMoveResult> {
  return claudeSessionMove.interpret(
    await claudeSessionMove.request(
      client,
      {
        paneKey: move.paneKey,
        accountId: choice === CLAUDE_SYSTEM_DEFAULT_CHOICE ? null : choice,
        ...(stopWork ? { stopWork: true as const } : {}),
        sessionId: target.sessionId,
        terminal: target.terminal
      },
      { timeoutMs: MOVE_TIMEOUT_MS }
    )
  )
}

export function mobileClaudeAccountMoveRefusalText(
  t: Translate,
  reason: ClaudeSessionMoveRefusal
): string {
  switch (reason) {
    case 'not_found':
      return t('session.claudeAccountMove.notFound', 'The terminal is no longer open.')
    case 'not_supported':
      return t(
        'session.claudeAccountMove.notSupported',
        'SSH, WSL and Claude Agent Teams terminals keep their own login.'
      )
    case 'no_session':
      return t(
        'session.claudeAccountMove.noSession',
        'Orca does not know which conversation this terminal runs.'
      )
    case 'session_changed':
      return t(
        'session.claudeAccountMove.sessionChanged',
        'This terminal restarted or now runs another conversation. Open the menu again to move it.'
      )
    case 'history_elsewhere':
      return t(
        'session.claudeAccountMove.historyElsewhere',
        'This conversation is saved in a Claude folder Orca does not manage, so another account cannot resume it.'
      )
    case 'history_unreachable':
      return t(
        'session.claudeAccountMove.historyUnreachable',
        "That account cannot see this conversation's history, so it cannot resume it."
      )
    case 'other_organization':
      return t(
        'session.claudeAccountMove.otherOrganization',
        'That account is in another organization, so Claude cannot resume this conversation there.'
      )
    case 'already_there':
      return t(
        'session.claudeAccountMove.alreadyThere',
        'The conversation already runs on that account.'
      )
    case 'account_unavailable':
      return t(
        'session.claudeAccountMove.accountUnavailable',
        'That account cannot run terminals on this computer.'
      )
    case 'needs_sign_in':
      return t('session.claudeAccountMove.signInFirst', 'Sign in to that account first.')
    case 'busy':
      return t(
        'session.claudeAccountMove.busy',
        'Another restart or terminal is using this conversation. Try again in a moment, or stop Claude in that other terminal first.'
      )
    case 'other_program':
      return t(
        'session.claudeAccountMove.otherProgram',
        'Another program is running in this terminal. Quit it, then try again.'
      )
    case 'unsent_text':
      return t(
        'session.claudeAccountMove.unsentText',
        "This terminal's prompt has unsent text. Send or clear it, then try again."
      )
    case 'working':
    case 'restart_failed':
      return t(
        'session.claudeAccountMove.restartFailed',
        'The terminal could not restart. Start it again to resume the conversation.'
      )
  }
}
