import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { PickerListDrawer } from '../../../../components/sheets/PickerListDrawer'
import {
  ANTIGRAVITY_CLI_LOGIN_ID,
  antigravityCliLogin
} from '../../../../../../src/shared/agent-accounts/antigravity/antigravity-cli-login'
import { cliLoginLabel } from '../../../../../../src/shared/agent-accounts/cli-login-label'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../src/shared/agent-accounts/managed-account-display-names'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import {
  antigravityChatAccountId,
  antigravitySwitchedMessage,
  antigravitySwitchFailedTitle,
  type AntigravityChatAccounts
} from '../../../../accounts/antigravity-account-switch'
import type { AntigravityAccountState } from '../../../../accounts/provider-account-operations'
import { failToast } from '../../../../components/feedback/fail-toast'

/** The chat's Antigravity account sheet and the row's way to open it; null `open` offers none. */
export function useMobileAntigravityChatAccountSheet(
  accounts: AntigravityChatAccounts | null | undefined,
  onToast: ((message: string, durationMs?: number) => void) | undefined
): { open: (() => void) | undefined; sheet: ReactNode } {
  // A copy, so a switch that frees the row (and drops `accounts`) leaves the sheet open.
  const [shown, setShown] = useState<AntigravityChatAccounts | null>(null)
  const close = useCallback(() => setShown(null), [])
  const open = useCallback(() => setShown(accounts ?? null), [accounts])
  // Why a ref: the session's toast callback may change identity every render.
  const toastRef = useRef(onToast)
  useLayoutEffect(() => {
    toastRef.current = onToast
  }, [onToast])
  // The switch message runs two lines, so it stays up long enough to read.
  const toast = useCallback((message: string) => toastRef.current?.(message, 4_000), [])
  return {
    open: accounts && onToast ? open : undefined,
    sheet: onToast ? (
      <MobileAntigravityChatAccountSheet accounts={shown} onClose={close} onToast={toast} />
    ) : null
  }
}

/** A usage-limited Antigravity chat's "Switch Account": its host's saved accounts; a pick moves the
 *  chat at its next message. Owned by the chat, so a switch that frees the row still finishes. */
export function MobileAntigravityChatAccountSheet({
  accounts,
  onClose,
  onToast
}: {
  accounts: AntigravityChatAccounts | null
  onClose: () => void
  onToast: (message: string) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [state, setState] = useState<AntigravityAccountState | null>(null)
  useEffect(() => {
    if (!accounts) {
      return
    }
    let current = true
    // Another surface may have switched or saved an account since this chat last looked.
    accounts.list().then(
      (next) => {
        if (!current) {
          return
        }
        // Removed elsewhere since the host offered the switch: nothing left to pick.
        if (next.accounts.length === 0) {
          onClose()
          return
        }
        setState(next)
      },
      (error: unknown) => {
        if (current) {
          failToast(onToast, failureText(t, error))
          onClose()
        }
      }
    )
    return () => {
      current = false
      setState(null)
    }
  }, [accounts, onClose, onToast, t])
  const cli = antigravityCliLogin(state)
  const selectedId =
    (state && antigravityChatAccountId(state)) ?? (cli ? ANTIGRAVITY_CLI_LOGIN_ID : '')
  const select = (id: string): void => {
    if (!accounts || (id === selectedId && !state?.signedOutAccountIds?.includes(id))) {
      return
    }
    const accountId = id === ANTIGRAVITY_CLI_LOGIN_ID ? null : id
    accounts.select(accountId).then(
      (next) =>
        onToast(
          next
            ? antigravitySwitchedMessage(t, next, accountId)
            : t(
                'chat.usageLimit.accountUnavailable',
                'This chat cannot move to another account. Hand it off to another agent instead.'
              )
        ),
      (error: unknown) => failToast(onToast, failureText(t, error))
    )
  }
  const savedLabel = t('accounts.screen.antigravitySaved', 'Saved Google account')
  return (
    <PickerListDrawer
      visible={accounts !== null}
      title={t('chat.usageLimit.accounts', 'Accounts')}
      items={[
        ...(cli ? [{ id: ANTIGRAVITY_CLI_LOGIN_ID, label: cliLoginLabel('antigravity', t) }] : []),
        ...(state?.accounts ?? []).map((account) => {
          const label = getOptionalEmailAccountPrimaryLabel(account, savedLabel)
          return {
            id: account.id,
            label,
            detail: account.email && label !== account.email ? account.email : undefined
          }
        })
      ]}
      selectedId={selectedId}
      onSelect={(item) => select(item.id)}
      onClose={onClose}
    />
  )
}

function failureText(t: ReturnType<typeof useMobileTranslation>, error: unknown): string {
  const title = antigravitySwitchFailedTitle(t)
  return error instanceof Error && error.message ? `${title} ${error.message}` : title
}
