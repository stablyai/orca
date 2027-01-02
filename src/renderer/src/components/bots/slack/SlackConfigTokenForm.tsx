import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import React, { useEffect, useId, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import type { BotRef } from '@/lib/bot-hosts'
import { connectorBrowserChoices } from '@/lib/bots/connectors/connector-page-browser-policy'
import type { BrowserOpenResult } from '@/lib/browser/navigation/browser-link-destination'
import { openSystemHttpLinkReportingOutcome } from '@/lib/browser/navigation/http-link-routing'
import {
  SLACK_CONFIG_REFRESH_TOKEN_PREFIX,
  slackConfigTokenKind
} from '#shared/connector-bot-slack-contract'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import { useClipboardReadOnReturn } from './use-clipboard-read-on-return'

export type SlackBrowserHandoff = (
  opening: Promise<boolean>,
  cancel: () => void
) => { beforeWorkspaceReveal: () => void } | void

const SLACK_APPS_URL = 'https://api.slack.com/apps'

/** Paste a workspace's configuration refresh token; it is cleared the moment it is sent. */
export function SlackConfigTokenForm({
  submitLabel,
  busy,
  error,
  onSubmit,
  aside,
  compact = false,
  onCancel,
  inlineSubmit = false,
  autoFocusField = false,
  onTokenChange,
  onUnsavedChange,
  browser
}: {
  submitLabel: string
  busy: boolean
  error: string | null
  onSubmit: (token: string) => void
  /** A quiet line above the steps, such as another way to get the app. */
  aside?: React.ReactNode
  /** Reconnecting a workspace: short steps with Slack's page as a link, the field without its label. */
  compact?: boolean
  /** A Cancel beside the submit button. */
  onCancel?: () => void
  /** Another of the dialog's buttons is its main action: a quiet submit beside the field. */
  inlineSubmit?: boolean
  /** The field takes focus when it appears: pasting is what is left to do. */
  autoFocusField?: boolean
  /** Told each time the field's token changes, typed, pasted, read off the clipboard or sent. */
  onTokenChange?: (token: string) => void
  /** Whether closing now loses a token. */
  onUnsavedChange: (unsaved: boolean) => void
  browser?: {
    bot: BotRef
    draft?: string
    clearSavedDraft: () => void
    onLocalBrowserOpen?: SlackBrowserHandoff
    stepAside: (token: string, localPage?: BrowserOpenResult) => void
  }
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const [token, setTokenState] = useState(browser?.draft ?? '')
  const currentToken = useRef(token)
  const setToken = (value: string): void => {
    currentToken.current = value
    setTokenState(value)
    onTokenChange?.(value)
    browser?.clearSavedDraft()
  }
  const [accessPasted, setAccessPasted] = useState(false)
  const trimmed = token.trim()
  const unsaved = trimmed !== ''
  useEffect(() => {
    onUnsavedChange(unsaved)
    return () => onUnsavedChange(false)
  }, [unsaved, onUnsavedChange])
  const [attempted, setAttempted] = useSubmitAttempt()
  const tokenError = useFieldError(attempted && !trimmed)
  // The access token only gets a pointer to the other one.
  const take = (text: string, onRefreshToken: (token: string) => void): boolean => {
    const kind = busy ? null : slackConfigTokenKind(text)
    if (kind === 'refresh') {
      onRefreshToken(text.trim())
    } else if (kind === 'access') {
      setAttempted(false)
      setToken('')
      setAccessPasted(true)
    }
    return kind !== null
  }
  // A token read off the clipboard only fills the field, so sending it stays the user's own click.
  const { expectCopy, dropPendingRead, stopExpecting } = useClipboardReadOnReturn((text) => {
    take(text, (refreshToken) => {
      setAccessPasted(false)
      setToken(refreshToken)
    })
  })
  const send = (value: string): void => {
    stopExpecting()
    setAccessPasted(false)
    setAttempted(false)
    setToken('')
    onSubmit(value)
  }

  // This computer's regular browser, as the picker's default: the token is pasted here either way.
  const openSlack = (): void => {
    expectCopy(openSystemHttpLinkReportingOutcome(SLACK_APPS_URL))
  }
  const browserButton = browser && !compact && (
    <ConnectorPageBrowserPicker
      bot={browser.bot}
      url={SLACK_APPS_URL}
      service="Slack"
      label={t('bots.slack.token.open', 'Get config token')}
      choices={connectorBrowserChoices('paste', { hostId: browser.bot.hostId })}
      onBeforeOpen={(destination, opening, cancel) => {
        if (destination === 'regular') {
          expectCopy(opening)
        } else {
          stopExpecting()
        }
        if (destination === 'local') {
          return browser.onLocalBrowserOpen?.(opening, cancel)
        }
      }}
      onOpened={(destination, localPage) => {
        if (destination !== 'regular') {
          browser.stepAside(currentToken.current, localPage)
        }
      }}
      onCopyLink={() => {
        stopExpecting()
        void copyClipboardText({
          text: SLACK_APPS_URL,
          failureMessage: t('bots.slack.token.copyFailed', 'Couldn’t copy {{url}}', {
            url: SLACK_APPS_URL
          }),
          successMessage: t('bots.slack.token.linkCopied', 'Slack app settings link copied')
        })
      }}
    />
  )

  const field = (
    <Input
      id={inputId}
      autoFocus={autoFocusField}
      type="password"
      placeholder={compact ? `${SLACK_CONFIG_REFRESH_TOKEN_PREFIX}…` : undefined}
      autoComplete="off"
      spellCheck={false}
      aria-invalid={error !== null || accessPasted}
      {...tokenError.props}
      value={token}

      onChange={(event) => {
        // What is typed wins over a clipboard read still pending.
        dropPendingRead()
        setAccessPasted(false)
        setToken(event.target.value)
      }}
      onPaste={(event) => {
        // A token the user pastes goes straight in.
        if (take(event.clipboardData.getData('text'), send)) {
          event.preventDefault()
        }
      }}
    />
  )
  const submit = (
    <Button type="submit" variant={inlineSubmit ? 'outline' : 'default'} disabled={busy}>
      {submitLabel}
    </Button>
  )

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        setAttempted(true)
        if (!trimmed || busy) {
          return
        }
        send(trimmed)
      }}
    >
      {aside}
      {compact ? (
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>
            <Button type="button" variant="link" size="inline" onClick={openSlack}>
              {t('bots.slack.token.openSettings', 'Open Slack app settings')}
              <ExternalLink />
            </Button>
          </li>
          <li>{t('bots.slack.token.generate', 'Generate a token for this workspace')}</li>
          <li>{t('bots.slack.token.copyRefresh', 'Copy the Refresh Token')}</li>
        </ol>
      ) : (
        <>
          {browserButton || (
            <Button type="button" variant="outline" className="w-full" onClick={openSlack}>
              {t('bots.slack.token.open', 'Get config token')}
              <ExternalLink />
            </Button>
          )}
          <ol className="list-decimal space-y-1.5 pl-5 text-sm">
            <li>
              {t(
                'bots.slack.token.step1',
                'In Slack app settings, find “Your App Configuration Tokens” and choose Generate Token.'
              )}
            </li>
            <li>{t('bots.slack.token.step2', 'Select the workspace for your bot.')}</li>
            <li>{t('bots.slack.token.step3', 'Copy the Refresh Token and paste it below.')}</li>
          </ol>
          <p className="text-sm text-muted-foreground">
            {t(
              'bots.slack.token.kept',
              'Orca Cloud keeps this token encrypted so your next bots in this workspace can reuse it.'
            )}
          </p>
        </>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={inputId} className={compact ? 'sr-only' : undefined}>
          {t('bots.slack.token.label', 'Configuration refresh token')}
        </Label>
        {/* The same wrappers either way: switching to an inline submit keeps the field, and its focus. */}
        <div className={inlineSubmit ? 'flex items-center gap-2' : undefined}>
          <div className={inlineSubmit ? 'min-w-0 flex-1' : undefined}>{field}</div>
          {inlineSubmit ? submit : null}
        </div>
        {tokenError.hint}
        {accessPasted ? (
          <p className="text-xs text-destructive">
            {t(
              'bots.slack.token.accessPasted',
              'That is the Access Token. Copy the Refresh Token, the one next to it.'
            )}
          </p>
        ) : error ? (
          <p className="text-xs text-destructive">{error}</p>
        ) : null}
      </div>
      {inlineSubmit ? null : (
        <DialogFooter>
          {onCancel ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                stopExpecting()
                onCancel()
              }}
            >
              {t('bots.slack.setup.cancel', 'Cancel')}
            </Button>
          ) : null}
          {submit}
        </DialogFooter>
      )}
    </form>
  )
}
