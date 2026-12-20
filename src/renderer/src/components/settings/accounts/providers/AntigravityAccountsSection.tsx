import { hostRpcErrorText } from '@/lib/host-copy/host-copy-text'
import { runWithFinally } from '@/lib/run-with-finally'
import { useContext, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  callAntigravityAccounts,
  reorderAntigravityAccounts,
  selectAntigravityAccount
} from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { attemptedDistroForTarget } from '@/runtime/provider-accounts/sign-in/pinned-wsl-distros'
import {
  recoverAfterFailedAntigravityAction,
  refreshAntigravityUsage,
  refreshHostAfterAddCurrent,
  resolvePinnedAntigravityTarget
} from '@/runtime/provider-accounts/sign-in/refresh-antigravity-usage'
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
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { clearAntigravityChatSignInError } from '@/runtime/provider-accounts/sign-in/antigravity-chat-sign-in-status'
import { AntigravityChatAuthMethodRow } from '../../../provider-accounts/AntigravityChatAuthMethodRow'
import { useAntigravityChatAuth } from '../../../provider-accounts/use-antigravity-chat-auth'
import { useAntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { ChatUnavailableOnWindowsNote } from '../../../agent/launch-settings/AgentChatChoiceControls'
import { structuredChatUnavailableOnPlatform } from '../../../../../../shared/agent-session/capabilities/structured-chat-platform-support'
import { useOnLaterChange } from './use-on-later-change'
import { useAntigravityAccountRun } from './use-antigravity-account-run'
import {
  announceAntigravityAccountSwitch,
  announceAntigravityAccountSwitchFailure
} from '@/lib/provider-accounts/antigravity-account-switch-toasts'
import { useAgyAccountList } from '@/runtime/provider-accounts/sign-in/use-agy-account-list'
import { ACCOUNTS_SECTION_IDS } from '../accounts-search'
import type { AccountsPanePaused } from '../accounts-pane-types'
import { runAntigravityAccountRename } from './antigravity-account-rename-runner'
import {
  agyAccountSearchText,
  agyAccountView,
  agyCurrentLabel,
  agyDescription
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
  hostUsageError,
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
  hostUsageError?: boolean
  accountUsage?: Parameters<typeof agyAccountView>[2]
  inactiveReads?: Parameters<typeof agyAccountView>[3]
  renameHostLabel: string | null
  ownerPlatform?: string | null
}): React.JSX.Element {
  const t = useTranslate()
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

  const handleRename = (account: AntigravityAccountSummary, displayName: string): void => {
    void runAntigravityAccountRename({
      owner,
      target,
      hostLabel: renameHostLabel,
      accountId: account.id,
      displayName,
      mounted,
      setRenamingAccountIds
    })
  }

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
        const attempt = { distro: attemptedDistroForTarget(target, state?.resolvedWslDistro) }
        try {
          if (action === 'List') {
            const listed = await refresh({
              fresh: true,
              quiet: keepShown,
              // An explicit List may force quota work; a background reread only drops
              // stale attribution and must not bypass cooldown/sign-in holds.
              invalidateWslCache: !keepShown,
              dropWslCache: keepShown
            })
            // Quota reads after the list settles, on the distro that same list resolved;
            // a failed list resolved none, so it must not dispatch from a stale snapshot.
            if (!keepShown && listed) {
              refreshAntigravityUsage(owner, target, listed)
            }
            return
          }
          const startedAt = captureSequence()
          if (action === 'Select' && accountId) {
            setSelectingId(accountId)
            const next = await selectAntigravityAccount(
              owner,
              await resolvePinnedAntigravityTarget(owner, target, attempt),
              accountId,
              readAntigravityRunningSessionsPolicy()
            )
            apply(next, startedAt)
            if (
              handleRunningAntigravityTerminalsAfterSelect({
                owner,
                target,
                previous: state,
                next,
                accountId
              }) !== 'handled'
            ) {
              announceAntigravityAccountSwitch(next, accountId, target.runtime === 'host')
            }
            return
          }
          const mutationTarget =
            action === 'Remove' || action === 'AddCurrent' || action === 'Reorder'
              ? await resolvePinnedAntigravityTarget(owner, target, attempt)
              : target
          const next =
            action === 'Reorder'
              ? await reorderAntigravityAccounts(
                  owner,
                  mutationTarget,
                  typeof argument === 'object' ? argument : []
                )
              : await callAntigravityAccounts(owner, mutationTarget, action, accountId)
          apply(next, startedAt)
          // Saving the unsaved host login retires its null-id host reading; on a WSL
          // live lane nothing else re-reads the host entry, so refresh it now. A failed
          // AddCurrent never reaches here, leaving the unsaved reading path unchanged.
          refreshHostAfterAddCurrent(action, owner, target)
        } catch (cause) {
          if (action === 'Select') {
            announceAntigravityAccountSwitchFailure(cause)
          }
          await recoverAfterFailedAntigravityAction(action, refresh, target, attempt.distro)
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

  const finishingSignIn = useSignInRefresh(signIn, chats && shown, reread)
  useOnLaterChange(accountSwitchingEnabled ? 'on' : 'off', () => void reread())
  const description = agyDescription(t, windowsHost, chats)

  const view = agyAccountView(state, limits, accountUsage, inactiveReads)
  const login = state?.currentAccount
  const unsaved = login && !login.unread && !state?.activeAccountId
  const fallback = t('accounts.antigravity.saved', 'Saved Google account')
  const showSetup = !query || match('agy')
  const showCurrent = showSetup || Boolean(unsaved && match(login.email, login.subject))
  const current = agyCurrentLabel(state, view, Boolean(listError), t)
  const count = state?.accounts.length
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
          googleBlocked={antigravityAddDisabledReason(t, {
            chats,
            chatsHere,
            state,
            listFailed: Boolean(listError),
            agyInstalled,
            expired: view.currentExpiredAt !== undefined,
            busy,
            signIn
          })}
          gateway={chatAuth.gateway}
          otherMethods={chatsHere ? chatAuth.otherMethods : []}
          onSignIn={() => {
            directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
            signIn.startForAccount(Boolean(state?.currentAccount))
          }}
          onPick={(method) => {
            directory?.revealAddition(ACCOUNTS_SECTION_IDS.antigravity)
            chatAuth.edit(method)
          }}
        />
      }
      signIn={google && <AntigravityAccountSignIn signIn={signIn} busy={busy} />}
      finishingSignIn={finishingSignIn}
      current={current}
      configured={Boolean(count || login || listError || state?.agyAdcAuth || signIn.signingIn)}
      limits={view.headerLimits}
      matches={showCurrent}
      matchedCount={
        query
          ? state?.accounts.filter((account) => match(agyAccountSearchText(account, fallback)))
              .length
          : undefined
      }
      description={showSetup && description}
      action={
        showSetup && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t('accounts.antigravity.refresh', 'Refresh accounts')}
                disabled={busy}
                onClick={() => {
                  void run('List')
                  chatAuth.retry()
                }}
              >
                {busy ? (
                  <Loader2 className="animate-spin text-muted-foreground" />
                ) : (
                  <RefreshCw className="text-muted-foreground" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('accounts.antigravity.refresh', 'Refresh accounts')}
            </TooltipContent>
          </Tooltip>
        )
      }
    >
      {chatsHere && showSetup ? (
        <AntigravityChatAuthMethodRow
          owner={owner}
          auth={chatAuth}
          // Saved accounts show order handles only when there are several to reorder.
          indent={Boolean(reorder) && (count ?? 0) > 1 && !query}
        />
      ) : null}
      <AntigravityAgyAccountRows
        state={state}
        view={view}
        showCurrent={showCurrent}
        selectingId={selectingId}
        showSetup={showSetup}
        error={error}
        hostUsageError={hostUsageError}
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
            handleRename(account, displayName)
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
    </AccountProvider>
  )
}
