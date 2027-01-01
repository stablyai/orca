import { useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import googleLogo from '@/assets/connector-brands/google.svg'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { PastedCodeForm } from '../../../provider-accounts/AntigravityChatSignInFlowPanel'
import { AntigravityChatAuthMethodItems } from '../../../provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityOtherChatAuthMethod } from '../../../provider-accounts/use-antigravity-chat-auth'
import type { AntigravityChatSignInControls } from '../../../provider-accounts/use-antigravity-chat-sign-in'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../../ui/dropdown-menu'
import { ignoreHeldKey } from '../../../ui/held-key-guard'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'

export type GoogleSignInChoice = {
  blocked?: string
  start: () => void
  close: () => void
}

/** The sign-in this pane started: open Google, then paste the code it shows. */
export function GoogleSignInDialog({
  signIn,
  choice,
  otherMethods,
  onPickOther
}: {
  signIn: AntigravityChatSignInControls
  choice?: GoogleSignInChoice
  otherMethods: readonly AntigravityOtherChatAuthMethod[]
  onPickOther: (method: AntigravityOtherChatAuthMethod) => void
}): React.JSX.Element {
  const t = useTranslate()
  const opener = useRef<Element | null>(null)
  const leave = choice?.close ?? signIn.leave
  const otherWays =
    otherMethods.length > 0 ? (
      <OtherWays
        methods={otherMethods}
        onPick={(method) => {
          leave()
          onPickOther(method)
        }}
      />
    ) : null
  const running = signIn.ownFlow || signIn.pending
  // agy takes one code per sign-in, so a rejected one ends it; offer the next try right here.
  const failure = choice || running || signIn.verification ? null : signIn.alert
  return (
    <Dialog
      open={!!choice || (signIn.startedHere && (running || failure !== null))}
      onOpenChange={(open) => {
        if (!open) {
          leave()
        }
      }}
    >
      <DialogContent
        size="confirm"
        className="gap-6 p-6 [&>[data-slot=dialog-close]]:top-6.5 [&>[data-slot=dialog-close]]:right-6"
        showCloseButton
        initialFocus={choice ? undefined : 'dialog'}
        // It has no trigger of its own for the focus to return to.
        onOpenAutoFocus={() => {
          opener.current = document.activeElement
        }}
        onCloseAutoFocus={() => {
          if (opener.current instanceof HTMLElement) {
            opener.current.focus()
          }
        }}
        // Coming back from the browser often starts with a click on the window.
        onInteractOutside={(event) => event.preventDefault()}
      >
        {failure === null ? (
          <SignInSteps signIn={signIn} choice={choice} otherWays={otherWays} />
        ) : (
          <>
            <Header>
              <span role="alert">{failure}</span>
            </Header>
            <div className="space-y-4">
              <Button
                autoFocus
                size="lg"
                className="w-full"
                onClick={() => signIn.startForAccount({ retry: true })}
              >
                {t('accounts.googleSignIn.retry', 'Try again')}
              </Button>
              {otherWays && <div className="-mx-1.5 -mb-1.5">{otherWays}</div>}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Header({ children }: { children: React.ReactNode }): React.JSX.Element {
  const t = useTranslate()
  return (
    <DialogHeader className="gap-2">
      <DialogTitle className="flex items-center gap-2">
        <AgentIcon agent="antigravity" size={16} />
        {t('accounts.googleSignIn.title', 'Sign in to Antigravity')}
      </DialogTitle>
      <DialogDescription>{children}</DialogDescription>
    </DialogHeader>
  )
}

/** Leaves Google for a method set up in the pane. */
function OtherWays({
  methods,
  onPick
}: {
  methods: readonly AntigravityOtherChatAuthMethod[]
  onPick: (method: AntigravityOtherChatAuthMethod) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size="xs" variant="ghost-muted">
          {t('components.native-chat.antigravityAuth.otherWaysLabel', 'Other ways to sign in')}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <AntigravityChatAuthMethodItems methods={methods} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SignInSteps({
  signIn,
  choice,
  otherWays
}: {
  signIn: AntigravityChatSignInControls
  choice?: GoogleSignInChoice
  otherWays: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const body = useRef<HTMLDivElement>(null)
  const [leftForGoogle, setLeftForGoogle] = useState(false)
  const url = choice || signIn.starting ? null : signIn.url
  const verifying = !choice && signIn.flow?.phase === 'verifying'
  const pasting = !choice && (verifying || leftForGoogle || (url !== null && signIn.browserOpened))
  const ready = choice ? !choice.blocked : !!url
  const openGoogle = (): void => {
    if (url) {
      setLeftForGoogle(true)
      openAppHttpLink(url, { destination: 'system' })
    }
  }
  return (
    <>
      <Header>
        <span role="status">
          {verifying
            ? t('accounts.antigravity.chatVerifying', 'Finishing sign-in…')
            : pasting
              ? t(
                  'accounts.googleSignIn.pasteDetail',
                  'After you sign in, Google shows a code. Paste it here.'
                )
              : t(
                  'accounts.googleSignIn.openDetail',
                  'Google will show you a code. Paste it here to finish.'
                )}
        </span>
      </Header>
      <div ref={body} className="space-y-4">
        {pasting ? (
          <PastedCodeForm signIn={signIn} verifying={verifying} inDialog />
        ) : (
          // Keyed so it takes the focus once it can be pressed.
          <Button
            key={ready ? 'ready' : 'starting'}
            autoFocus={!choice && ready}
            onKeyDown={choice ? ignoreHeldKey(undefined) : undefined}
            size="lg"
            className="w-full"
            disabled={!ready}
            onClick={choice?.start ?? openGoogle}
          >
            {choice || url ? (
              <img src={googleLogo} alt="" className="size-4" />
            ) : (
              <LoadingSpinner />
            )}
            {t('accounts.googleSignIn.continue', 'Continue with Google')}
          </Button>
        )}
        {choice?.blocked && (
          <p role="status" className="text-xs text-muted-foreground">
            {choice.blocked}
          </p>
        )}
        {(!choice || otherWays) && (
          <div className="-mx-1.5 -mb-1.5 flex flex-wrap items-center gap-2">
            {!choice && (
              <CopyTextButton
                showLabel
                variant="ghost-muted"
                text={url ?? ''}
                label={t('accounts.hostSignIn.copyLink', 'Copy link')}
                onCopied={() => {
                  // A slow clipboard write can finish after the user has moved to another control.
                  if (body.current?.contains(document.activeElement)) {
                    setLeftForGoogle(true)
                  }
                }}
              />
            )}
            {pasting && (
              <Button size="xs" variant="ghost-muted" disabled={!url} onClick={openGoogle}>
                {t('accounts.googleSignIn.openAgain', 'Open Google again')}
              </Button>
            )}
            {otherWays}
          </div>
        )}
      </div>
    </>
  )
}
