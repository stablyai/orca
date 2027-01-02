import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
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
import { ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/account-runtime-capabilities'
import {
  handleRunningAntigravityTerminalsAfterSelect,
  readAntigravityRunningSessionsPolicy
} from '@/lib/provider-accounts/antigravity-account-switch-sessions'
import { AccountProvider, ProviderDirectory, useAccountFilter } from '../account-provider'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AntigravityAccountSummary,
  AntigravityAccountTarget
} from '#shared/agent-accounts/antigravity/antigravity-account-types'
import { getOptionalEmailAccountInlineLabel } from '#shared/agent-accounts/managed-account-display-names'
import { antigravityAddDisabledReason } from './antigravity-add-disabled-reason'
import { AntigravityAccountSignIn, useSignInRefresh } from './AntigravityAccountSignIn'
import { AntigravityAddAccountMenu } from './AntigravityAddAccountMenu'
import { clearAntigravityChatSignInError } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { AntigravityChatAuthMethodRow } from '../../../provider-accounts/AntigravityChatAuthMethodRow'
import {
  useAntigravityChatAuth,
  type AntigravityOtherChatAuthMethod
} from '../../../provider-accounts/use-antigravity-chat-auth'
import { useAntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { ChatUnavailableOnWindowsNote } from '../../../agent/launch-settings/AgentChatChoiceControls'
import { structuredChatUnavailableOnPlatform } from '#shared/agent-session/capabilities/structured-chat-platform-support'
import { useOnLaterChange } from '@/runtime/provider-accounts/sign-in/use-on-later-change'
import { useAntigravityAccountRun } from './use-antigravity-account-run'
import {
  announceAntigravityAccountSwitch,
  announceAntigravityAccountSwitchFailure
} from '@/lib/provider-accounts/antigravity-account-switch-toasts'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/agy-account-list-store'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import type { AccountsPanePaused } from '../accounts-pane-types'
import { SignInAgainButton } from '../account-problem'
import { RemoveAntigravityAccountDialog } from '../accounts-pane-removal-dialogs'
import { AccountRowActionButton } from '../provider-account-list'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'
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
  renameHostLabel: string | null
  ownerPlatform?: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const name = t('accounts.antigravity.title', 'Antigravity')
  const { query, match } = useAccountFilter(name)
  const [choosing, setChoosing] = useState(false)
  const [actionError, setActionError] = useState<AntigravityAccountError | null>(null)
  const [selectingId, setSelectingId] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<AntigravityAccountSummary | null>(null)
  const [removeId, setRemoveId] = useState<string | null>(null)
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
    // Web popups need a click once the host has supplied the URL.
    openBrowser: !isWebClientLocation(),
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
    argument: string | readonly string[] | undefined,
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
          if (action === 'Select' && accountId) {
            setSelectingId(accountId)
            const previous = state
            const next = await selectAntigravityAccount(
              owner,
              target,
              accountId,
              readAntigravityRunningSessionsPolicy()
            )
            apply(next, startedAt)
            if (
              handleRunningAntigravityTerminalsAfterSelect({
                owner,
                target,
                previous,
                next,
                accountId
              }) !== 'handled'
            ) {
              announceAntigravityAccountSwitch(next, accountId, target.runtime === 'host')
            }
            return
          }
          const next =
            action === 'Reorder'
              ? await reorderAntigravityAccounts(
                  owner,
                  target,
                  typeof argument === 'object' ? argument : []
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
          // A background re-read fails quietly, and a failed switch says why in its toast.
          if (mounted.current && !keepShown && action !== 'Select') {
            setActionError({
              message:
                cause instanceof Error
                  ? hostRpcErrorText(cause, t)
                  : 'Antigravity account action failed.',
              accountId: accountId ?? null
            })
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

  useSignInRefresh(signIn, chats && shown, reread)
  useOnLaterChange(accountSwitchingEnabled ? 'on' : 'off', () => void reread())
  const view = agyAccountView(state, limits, accountUsage, inactiveReads)
  const login = state?.currentAccount
  const unsaved = login && !login.unread && !state?.activeAccountId
  const fallback = t('accounts.antigravity.saved', 'Saved Google account')
  const showSetup = !query || match('agy')
  const showCurrent = showSetup || Boolean(unsaved && match(login.email, login.subject))
  const expired = !view.launchesUse && view.currentExpiredAt !== undefined
  const expiredText = agyExpiredOn(view.currentExpiredAt, locale, t)
  const launch = view.launchAccount
  const current = agyCurrentLabel(state, view, Boolean(listError), t)
  const count = state?.accounts.length
  const removing = state?.accounts.find((account) => account.id === removeId)
  const reorder =
    reorderEnabled && (ownerKind === 'local' || remoteCanReorder)
      ? (ids: string[]) => void run('Reorder', ids)
      : undefined

  const googleBlocked = antigravityAddDisabledReason(t, {
    chats,
    chatsHere,
    state,
    listFailed: Boolean(listError),
    agyInstalled,
    expired: view.currentExpiredAt !== undefined,
    busy,
    signIn
  })
  const pickOther = (method: AntigravityOtherChatAuthMethod): void => {
    directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
    chatAuth.edit(method)
  }
  const startGoogle = (): void => {
    setChoosing(false)
    signIn.startForAccount({ changeAccount: Boolean(state?.currentAccount) })
  }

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
          googleBlocked={googleBlocked}
          working={busy || signIn.ownFlow || signIn.pending}
          gateway={chatAuth.gateway}
          otherMethods={chatsHere ? chatAuth.otherMethods : []}
          onSignIn={() => {
            directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
            if (chatAuth.gateway) {
              startGoogle()
            } else {
              setChoosing(true)
            }
          }}
          onPick={pickOther}
        />
      }
      refreshAction={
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
      }
      signInAgain={
        !expired || state?.agyAdcAuth ? null : signInControls ? (
          <SignInAgainButton
            identity={joinAccountDetails([name, current])}
            problem={{ lines: [expiredText] }}
            disabled={busy || signIn.signInDisabled}
            onSignIn={() => {
              directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
              signIn.addAccount()
            }}
          />
        ) : (
          <span className="text-xs text-muted-foreground">{expiredText}</span>
        )
      }
      signIn={
        google && (
          <AntigravityAccountSignIn
            signIn={signIn}
            busy={busy}
            otherMethods={chatAuth.otherMethods}
            choice={
              choosing
                ? { blocked: googleBlocked, start: startGoogle, close: () => setChoosing(false) }
                : undefined
            }
            onPickOther={pickOther}
          />
        )
      }
      current={current}
      configured={Boolean(count || login || listError || state?.agyAdcAuth || signIn.signingIn)}
      limits={launch && !expired && !state?.agyAdcAuth ? view.readings.get(launch.id) : undefined}
      matches={showCurrent}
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
        showCurrent={showCurrent}
        selectingId={selectingId}
        showSetup={showSetup}
        error={error}
        busy={busy}
        windowsHost={windowsHost}
        run={(action, accountId) => void run(action, accountId)}
        onRemove={setRemoveId}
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
      {chats && showSetup ? (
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
      <RemoveAntigravityAccountDialog
        open={removing !== undefined}
        account={removing ? getOptionalEmailAccountInlineLabel(removing, fallback) : ''}
        host={label}
        onClose={() => setRemoveId(null)}
        onRemove={() => {
          if (!removing) {
            return
          }
          setRemoveId(null)
          void run('Remove', removing.id)
        }}
      />
    </AccountProvider>
  )
}
