import React, { useState } from 'react'
import { Ellipsis, Plus, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { SettingsBadge } from '@/components/settings/form-controls/SettingsFormControls'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type {
  GoogleAccountView,
  GoogleStatusView
} from '../../../../../shared/google/google-connect-types'
import type { GoogleServiceChoice } from '../../../../../shared/google/google-scopes'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { joinSentences } from '../../../../../shared/text/sentence-joining'
import { STATUS_DOT_CLASSES } from '../bot-connector-row-parts'
import {
  googleAccountChoices,
  googleSignInChoices,
  googleReadinessFixer,
  useGoogleAdminCopy,
  useRecheckWhileBroken
} from './google-account-readiness'
import { GoogleAddServiceDialog } from './GoogleAddServiceDialog'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { googleAccountApp } from '../../../../../shared/google/google-account-app'
import { disconnectGoogle, refreshGoogle } from './google-connect-client'
import {
  googleFixLabel,
  googleProblems,
  googleReadinessFace,
  googleRowProblem,
  googleServiceLabel
} from './google-copy'

// A translated label wider than the row wraps inside its button instead of passing the list's edge.
const WRAPPING_BUTTON_CLASS = 'h-auto min-h-8 max-w-full whitespace-normal'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * One Google account in Settings › Google, styled like the GitHub accounts list: its services or its
 * first problem with that fix, Set as default, and a menu with Add a service and Remove.
 */
export function GoogleAccountRow({
  target,
  google,
  account,
  isDefault,
  nextDefault,
  canSetDefault,
  signIn
}: {
  target: RuntimeClientTarget
  google: GoogleStatusView
  account: GoogleAccountView
  isDefault: boolean
  /** The account that takes over when this default is removed. */
  nextDefault: string | null
  /** False on a host too old to keep a default. */
  canSetDefault: boolean
  /** Null when no sign-in can finish from here, so nothing that needs one is offered. */
  signIn: ((services: readonly GoogleServiceChoice[], account: string) => void) | null
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const confirm = useConfirmationDialog()
  const [adding, setAdding] = useState(false)
  // Sign-in gone (the host's last bot removed) closes Add a service, whose only action is a sign-in.
  if (adding && !signIn) {
    setAdding(false)
  }
  const app = googleAccountApp(account, google.client)
  const choices = googleAccountChoices(account)
  const connected = account.status === 'connected'
  const problems = connected ? googleProblems(account) : []
  // Without a sign-in, lead with a problem whose fix needs none, so that fix stays reachable.
  const problem =
    (signIn
      ? undefined
      : problems.find((entry) => googleReadinessFace(entry.readiness).fix !== 'allow-again')) ??
    problems[0] ??
    null
  useRecheckWhileBroken(target, connected && problem?.readiness.state === 'api-disabled')
  const admin = useGoogleAdminCopy(app.clientId)
  const fix = googleReadinessFixer({
    target,
    account,
    projectId: app.projectId,
    onCopyForAdmin: admin.copyForAdmin,
    onAllowAgain: (services) => signIn?.(services, account.email)
  })
  const face = problem ? googleReadinessFace(problem.readiness) : null
  const fixLabel = face?.fix && (signIn || face.fix !== 'allow-again') ? face.fix : null
  // Drive stands for Docs and Sheets too, as the service picker groups them.
  const ready = new Set(
    account.services.filter((entry) => entry.state === 'ready').map((entry) => entry.service)
  )
  const servicesLine = new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
    (['gmail', 'calendar', 'drive'] as const)
      .filter((service) => ready.has(service))
      .map((service) => googleServiceLabel(service))
  )

  const disconnect = async (revoke: boolean): Promise<void> => {
    const promoted =
      isDefault && nextDefault
        ? t('bots.google.disconnect.promotes', '{{email}} becomes the default.', {
            email: nextDefault
          })
        : ''
    const confirmed = await confirm({
      title: t('bots.google.disconnect.title', 'Disconnect {{email}}?', {
        email: account.email
      }),
      description: joinSentences([
        revoke
          ? t(
              'bots.google.disconnect.revokeNote',
              'Bots stop using this account here, and Google cancels Orca’s access everywhere it was allowed.'
            )
          : google.accounts.length > 1
            ? t('bots.google.disconnect.removeOneNote', 'Bots stop using this account here.')
            : t(
                'bots.google.disconnect.removeNote',
                'Bots stop using this account here. Bot settings stay, so Connect Google turns it back on.'
              ),
        promoted
      ]),
      confirmLabel: t('bots.google.disconnect.confirm', 'Disconnect'),
      confirmVariant: 'destructive'
    })
    if (confirmed) {
      await disconnectGoogle(target, account.email, revoke).catch((error: unknown) =>
        toast.error(errorText(error))
      )
    }
  }

  const makeDefault = (): void => {
    void callRuntimeRpc(target, 'google.default.set', { account: account.email })
      .then(() => refreshGoogle(target))
      .catch((error: unknown) => toast.error(errorText(error)))
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
      <div className="min-w-0 grow basis-40">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <span className="truncate">{account.email}</span>
          {isDefault ? (
            <SettingsBadge className="shrink-0 border-foreground/30 text-foreground">
              {t('bots.google.defaultBadge', 'Default')}
            </SettingsBadge>
          ) : null}
        </p>
        {!connected || problem ? (
          <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
            <span className={STATUS_DOT_CLASSES.attention} aria-hidden />
            {problem
              ? googleRowProblem(problem)
              : t('bots.google.row.signedOut', 'Signed out by Google')}
          </p>
        ) : (
          <p className="truncate text-xs text-muted-foreground">{servicesLine}</p>
        )}
        {admin.statusRegion}
        {!connected && account.googleError ? (
          <p className="text-xs break-words text-muted-foreground">{account.googleError}</p>
        ) : null}
      </div>
      {/* One group, so the actions move under the email together instead of splitting across lines. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {!connected ? (
          signIn ? (
            <Button size="sm" onClick={() => signIn(googleSignInChoices(account), account.email)}>
              {t('bots.google.reconnect', 'Reconnect')}
            </Button>
          ) : null
        ) : problem && fixLabel ? (
          <Button
            size="sm"
            variant="outline"
            className={WRAPPING_BUTTON_CLASS}
            disabled={fixLabel === 'copy-for-admin' && !app.clientId}
            onClick={() => fix(problem.readiness)}
          >
            <span className="py-1">
              {fixLabel === 'copy-for-admin' && admin.copiedLabel
                ? admin.copiedLabel
                : googleFixLabel(fixLabel)}
            </span>
          </Button>
        ) : null}
        {canSetDefault && !isDefault ? (
          <Button
            size="sm"
            variant="outline"
            className={WRAPPING_BUTTON_CLASS}
            onClick={makeDefault}
          >
            <span className="py-1">{t('bots.google.setDefault', 'Set as default')}</span>
          </Button>
        ) : null}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('bots.google.accountActions', '{{email}} actions', {
                email: account.email
              })}
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {connected && signIn ? (
              <>
                <DropdownMenuItem onSelect={() => setAdding(true)}>
                  <Plus />
                  {t('bots.google.addServiceMenu', 'Add a service…')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem variant="destructive" onSelect={() => void disconnect(false)}>
              <Unplug />
              {t('bots.google.disconnect.remove', 'Remove from this computer')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => void disconnect(true)}>
              <Unplug />
              {t('bots.google.disconnect.revoke', 'Remove and revoke at Google')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {signIn ? (
        <GoogleAddServiceDialog
          open={adding}
          onOpenChange={setAdding}
          have={choices}
          projectId={app.projectId ?? undefined}
          account={account.email}
          onSignIn={(picked) => {
            setAdding(false)
            signIn(picked, account.email)
          }}
        />
      ) : null}
    </div>
  )
}
