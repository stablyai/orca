import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
import { ANTIGRAVITY_CLI_LOGIN_ID } from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import { AgentCliUpdateButton } from '@/components/agent-cli-update/AgentCliUpdateButton'
import { useAgentCliUpdate } from '@/components/agent-cli-update/use-agent-cli-update'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import { useContext, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  callAntigravityAccounts,
  reorderAntigravityAccounts,
  selectAntigravityAccount
} from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import { ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import {
  handleRunningAntigravityTerminalsAfterSelect,
  readAntigravityRunningSessionsPolicy
} from '@/lib/provider-accounts/antigravity-account-switch-sessions'
import { AccountProvider, ProviderDirectory, useAccountFilter } from '../account-provider'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AntigravityAccountSummary,
  AntigravityAccountTarget
} from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { antigravityAddDisabledReason } from './antigravity-add-disabled-reason'
import { AntigravityAccountSignIn, useSignInRefresh } from './AntigravityAccountSignIn'
import { AntigravityAddAccountMenu } from './AntigravityAddAccountMenu'
import { clearAntigravityChatSignInError } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { AntigravityChatAuthMethodRow } from '../../../provider-accounts/AntigravityChatAuthMethodRow'
import { useAntigravityChatAuth } from '../../../provider-accounts/use-antigravity-chat-auth'
import { useAntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { ChatUnavailableOnWindowsNote } from '../../../agent/launch-settings/AgentChatChoiceControls'
import { structuredChatUnavailableOnPlatform } from '../../../../../../shared/agent-session/capabilities/structured-chat-platform-support'
import { useOnLaterChange } from '@/runtime/provider-accounts/sign-in/use-on-later-change'
import { useAntigravityAccountRun } from './use-antigravity-account-run'
import {
  announceAntigravityAccountSwitch,
  announceAntigravityAccountSwitchFailure
} from '@/lib/provider-accounts/antigravity-account-switch-toasts'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import type { AccountsPanePaused } from '../accounts-pane-types'
import { AccountRowActionButton } from '../provider-account-list'
import { runAntigravityAccountRename } from './antigravity-account-rename-runner'
import {
  agyExpiredOn,
  agyAccountSearchText,
  agyAccountView,
  agyCurrentLabel
} from './antigravity-account-view'
import {
  AntigravityAgyAccountRows,
  type AntigravityAccountAction,
  type AntigravityAccountError
} from './AntigravityAgyAccountRows'
import {
  agyTooOldForSavedAccounts,
  antigravityCliLoginView,
  antigravityClosedRow
} from './antigravity-cli-login-view'
import { AntigravityAgyCliRow } from './AntigravityAgyCliRow'

export function AntigravityAccountsSection({
  owner,
  accountSwitchingEnabled,
  reorderEnabled,
  pausedAccounts,
  target,
  label,
  limits,
  accountUsage,
  inactiveReads,
  cliLoginUsage,
  renameHostLabel,
  ownerPlatform
}: {
  owner: RuntimeClientTarget
  accountSwitchingEnabled: boolean
  reorderEnabled: boolean
  pausedAccounts?: AccountsPanePaused
  target: AntigravityAccountTarget
  label: string
  limits?: Parameters<typeof agyAccountView>[1]
  accountUsage?: Parameters<typeof agyAccountView>[2]
  inactiveReads?: Parameters<typeof agyAccountView>[3]
  cliLoginUsage?: Parameters<typeof agyAccountView>[1]
  renameHostLabel: string | null
  ownerPlatform?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const name = t('accounts.antigravity.title', 'Antigravity')
  const { query, match } = useAccountFilter(name)
  const [actionError, setActionError] = useState<AntigravityAccountError | null>(null)
  const [selectingId, setSelectingId] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<AntigravityAccountSummary | null>(null)
  const [renamingAccountIds, setRenamingAccountIds] = useState<ReadonlySet<string>>(() => new Set())
  const mounted = useRef(true)
  const { busy, run } = useAntigravityAccountRun(perform, mounted)
  const ownerKind = owner.kind
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null
  const windowsHost = ownerPlatform === 'win32' && target.runtime === 'host'
  const runtime = target.runtime
  // Chats run on the host itself, never in a WSL distro.
  const chats = runtime !== 'wsl'
  const {
    state,
    error: listError,
    shown,
    refresh,
    apply,
    captureSequence
  } = useAgyAccountList(owner, target, {
    follow: true,
    quiet: false,
    onLoginChange: () => {
      setActionError(null)
      // The sign-in store follows the host's agy, which a WSL distro's login doesn't change.
      if (chats) {
        clearAntigravityChatSignInError(owner)
      }
    }
  })
  const error: AntigravityAccountError | null =
    actionError ?? (listError ? { message: listError, accountId: null } : null)
  const remoteCanReorder = useRuntimeEnvironmentCapability(
    reorderEnabled && state && state.accounts.length > 1 ? environmentId : null,
    ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY
  )
  const chatsHere = chats && !structuredChatUnavailableOnPlatform('antigravity', ownerPlatform)
  // The host finds agy as its chats do; an older host doesn't say, so its agent list answers.
  const hostSays = state === null || state.agyInstalled !== undefined
  const agents = useDetectedAgents(
    !chats || hostSays
      ? undefined
      : environmentId
        ? { kind: 'runtime', environmentId }
        : { kind: 'local' },
    'all'
  )
  // The user installs agy; signing it in runs it, so that waits until the host finds it.
  const agyInstalled = !chats
    ? null
    : hostSays
      ? (state?.agyInstalled ?? null)
      : (agents.detectedIds?.includes('antigravity') ?? null)
  const signIn = useAntigravityChatSignInControls({
    owner,
    label,
    disabled: !chatsHere || agyInstalled !== true,
    onStart: () => setActionError(null)
  })
  const directory = useContext(ProviderDirectory)
  // A pick moves new chats between agy's own home and Orca's, which the description follows.
  const reread = () => run('List', undefined, true)
  const chatAuth = useAntigravityChatAuth(owner, chatsHere, () => void reread())
  const signInControls = chatsHere && agyInstalled === true ? signIn : undefined
  const google = signInControls && !state?.agyAdcAuth

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const handleRename = (account: AntigravityAccountSummary, displayName: string): Promise<void> =>
    runAntigravityAccountRename({
      owner,
      target,
      hostLabel: renameHostLabel,
      accountId: account.id,
      displayName,
      mounted,
      setRenamingAccountIds
    })

  /** `keepShown`: a background re-read, which leaves an error on screen. */
  async function perform(
    action: AntigravityAccountAction | 'Reorder',
    argument: string | readonly string[] | null | undefined,
    keepShown: boolean
  ) {
    const accountId = typeof argument === 'string' ? argument : undefined
    if (!keepShown) {
      setActionError(null)
    }
    return runWithFinally(
      async () => {
        try {
          if (action === 'List') {
            await refresh({ fresh: true, quiet: keepShown })
            return
          }
          const startedAt = captureSequence()
          if (action === 'Select' && (accountId || argument === null)) {
            const chosen = accountId ?? null
            setSelectingId(chosen ?? ANTIGRAVITY_CLI_LOGIN_ID)
            const previous = state
            const next = await selectAntigravityAccount(
              owner,
              target,
              chosen,
              readAntigravityRunningSessionsPolicy()
            )
            apply(next, startedAt)
            if (
              handleRunningAntigravityTerminalsAfterSelect({
                owner,
                target,
                previous,
                next,
                accountId: chosen
              }) !== 'handled'
            ) {
              announceAntigravityAccountSwitch(next, chosen, target.runtime === 'host')
            }
            return
          }
          const next =
            action === 'Reorder'
              ? await reorderAntigravityAccounts(
                  owner,
                  target,
                  Array.isArray(argument) ? argument : []
                )
              : await callAntigravityAccounts(owner, target, action, accountId)
          apply(next, startedAt)
        } catch (cause) {
          if (action === 'Select') {
            announceAntigravityAccountSwitchFailure(cause)
          }
          if (
            action === 'Select' ||
            action === 'Remove' ||
            action === 'AddCurrent' ||
            action === 'Reorder'
          ) {
            await refresh({ fresh: true, quiet: true })
          }
          const message =
            cause instanceof Error
              ? hostRpcErrorText(cause, t)
              : 'Antigravity account action failed.'
          if (action === 'ReadCurrent' && state?.signedOutAccountIds) {
            toast.error(message)
            return
          }
          // A background re-read fails quietly, and a failed switch says why in its toast.
          if (mounted.current && !keepShown && action !== 'Select') {
            setActionError({ message, accountId: accountId ?? null })
          }
        }
      },
      () => {
        if (action === 'Select' && mounted.current) {
          setSelectingId(null)
        }
      }
    )
  }

  const finishingSignIn = useSignInRefresh(signIn, chats && shown, reread)
  useOnLaterChange(accountSwitchingEnabled ? 'on' : 'off', () => void reread())
  const view = agyAccountView(state, limits, accountUsage, inactiveReads)
  const login = state?.currentAccount
  const { installedVersion } = useAgentCliUpdate(chats ? owner : null, 'antigravity')
  const privateLogins = state?.signedOutAccountIds !== undefined
  const unsaved = login && !privateLogins && !login.unread && !state?.activeAccountId
  const fallback = t('accounts.antigravity.saved', 'Saved Google account')
  const showSetup = !query || match('agy')
  const showCurrent = showSetup || Boolean(unsaved && match(login.email, login.subject))
  const expired = !view.launchesUse && view.currentExpiredAt !== undefined
  const current = agyCurrentLabel(state, view, Boolean(listError), t)
  const count = state?.accounts.length
  const oldAgy = agyTooOldForSavedAccounts(state, installedVersion, ownerPlatform)
  const addBlocked = antigravityAddDisabledReason(t, {
    chats,
    chatsHere,
    state,
    listFailed: Boolean(listError),
    agyInstalled,
    oldAgy,
    expired: view.currentExpiredAt !== undefined,
    busy,
    signIn
  })
  const startAdd = () => {
    directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
    signIn.startForAccount({ changeAccount: Boolean(state?.currentAccount) })
  }
  const cli = antigravityCliLoginView({
    state,
    view,
    live: limits,
    lastRead: cliLoginUsage,
    here: owner.kind === 'local',
    host: label,
    tooOld: oldAgy,
    signIn: { start: startAdd, disabled: Boolean(addBlocked) },
    matches: (...values) => showSetup || match(...values),
    locale,
    t
  })
  const updateAgy = oldAgy ? (
    <AgentCliUpdateButton
      detectionTarget={environmentId ? { kind: 'runtime', environmentId } : { kind: 'local' }}
      agent="antigravity"
      label={t('accounts.antigravity.updateAgy', 'Update agy')}
      size="toolbar"
    />
  ) : null
  const closed = antigravityClosedRow({
    state,
    view,
    cli,
    updateAgy,
    current,
    name,
    problem: expired ? agyExpiredOn(view.currentExpiredAt, locale, t) : null,
    signInAgain: signInControls && {
      disabled: busy || signIn.signInDisabled,
      start: (accountId) => {
        // The link, the pasted code and Cancel show inside the open provider.
        directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
        signIn.addAccount(accountId)
      }
    },
    t
  })
  const reorder =
    reorderEnabled && (ownerKind === 'local' || remoteCanReorder)
      ? (ids: string[]) => void run('Reorder', ids)
      : undefined

  return (
    <AccountProvider
      id={ACCOUNTS_SECTION_IDS.antigravity}
      title={
        <span className="flex items-center gap-2">
          <AgentIcon agent="antigravity" size={16} />
          {name}
        </span>
      }
      name={name}
      count={count}
      headerAction={
        <AntigravityAddAccountMenu
          provider={name}
          googleBlocked={addBlocked}
          gateway={chatAuth.gateway}
          otherMethods={chatsHere ? chatAuth.otherMethods : []}
          onSignIn={startAdd}
          onPick={(method) => {
            directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
            chatAuth.edit(method)
          }}
        />
      }
      refreshAction={
        // The closed row has no room for it beside a button.
        privateLogins && closed.button ? undefined : (
          <AccountRowActionButton
            className="size-8"
            icon={<RefreshCw className="size-3.5" />}
            label={t('accounts.antigravity.refresh', 'Refresh accounts')}
            pending={busy}
            onClick={() => {
              void run('List')
              chatAuth.retry()
            }}
          />
        )
      }
      shortSignIn={closed.short}
      signInAgain={closed.button}
      signIn={google && <AntigravityAccountSignIn signIn={signIn} busy={busy} />}
      finishingSignIn={finishingSignIn}
      current={closed.current}
      currentHint={closed.hint}
      configured={Boolean(count || login || listError || state?.agyAdcAuth || signIn.signingIn)}
      limits={closed.limits}
      matches={showCurrent || cli !== null}
      matchedCount={
        query
          ? state?.accounts.filter((account) => match(agyAccountSearchText(account, fallback)))
              .length
          : undefined
      }
    >
      {chatsHere && showSetup ? (
        <AntigravityChatAuthMethodRow owner={owner} auth={chatAuth} />
      ) : null}
      <AntigravityAgyAccountRows
        state={state}
        view={view}
        showCurrent={showCurrent && !privateLogins}
        cli={cli}
        updateAgy={updateAgy}
        selectingId={selectingId}
        showSetup={showSetup}
        error={error}
        busy={busy}
        windowsHost={windowsHost}
        run={(action, accountId) => void run(action, accountId)}
        reorder={reorder}
        rename={{
          editingId: renameTarget?.id ?? null,
          pendingIds: renamingAccountIds,
          start: setRenameTarget,
          save: (account, displayName) => {
            setRenameTarget((current) => (current?.id === account.id ? null : current))
            return handleRename(account, displayName)
          },
          cancel: (account) =>
            setRenameTarget((current) => (current?.id === account.id ? null : current))
        }}
        pause={chats ? pausedAccounts : undefined}
        terminalOnly={chatAuth.skipsGoogleLogin}
        {...(signInControls ? { signIn: signInControls } : {})}
      />
      {chats && showSetup && !(updateAgy && view.launchAccount) ? (
        <AntigravityAgyCliRow
          owner={owner}
          installed={agyInstalled}
          checking={busy || agents.isRefreshing}
          onCheckAgain={() => {
            // An older host answers from its agent list, which a re-list alone doesn't refresh.
            if (!hostSays) {
              void agents.refresh()
            }
            void run('List')
          }}
        />
      ) : null}
      {chats && !chatsHere && showSetup ? <ChatUnavailableOnWindowsNote label={name} /> : null}
    </AccountProvider>
  )
}
