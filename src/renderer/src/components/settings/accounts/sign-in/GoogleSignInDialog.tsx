import { useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import googleLogo from '@/assets/connector-brands/google.svg'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { PastedCodeForm } from '@/components/provider-accounts/AntigravityChatSignInFlowPanel'
import { AntigravityChatAuthMethodItems } from '@/components/provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityOtherChatAuthMethod } from '@/components/provider-accounts/use-antigravity-chat-auth'
import type { AntigravityChatSignInControls } from '@/components/provider-accounts/use-antigravity-chat-sign-in'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ignoreHeldKey } from '@/components/ui/held-key-guard'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'

/** The words of a new step fade in over its first frames. */
const STEP_FADE = 'block animate-in fade-in-0 duration-200 motion-reduce:animate-none'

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
        size="sign-in"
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
            <Header title={t('accounts.googleSignIn.failedTitle', "Sign-in didn't finish")}>
              <span role="alert">{failure}</span>
            </Header>
            <div className="space-y-4">
              <Button
                autoFocus
                size="lg"
                className="h-11 w-full"
                onClick={() => signIn.startForAccount({ retry: true })}
              >
                {t('accounts.googleSignIn.retry', 'Try again')}
              </Button>
              {otherWays && <div className="flex justify-center">{otherWays}</div>}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Header({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <DialogHeader>
      <span className="mb-3 flex size-12 items-center justify-center rounded-xl border border-border bg-background shadow-xs dark:bg-secondary">
        <AgentIcon agent="antigravity" size={26} />
      </span>
      <DialogTitle>
        <span key={title} className={STEP_FADE}>
          {title}
        </span>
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
      <DropdownMenuContent align="center">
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
  const opening = !choice && !url
  const openGoogle = (): void => {
    if (url) {
      setLeftForGoogle(true)
      openAppHttpLink(url, { destination: 'system' })
    }
  }
  return (
    <>
      <Header
        title={
          verifying
            ? t('accounts.antigravity.chatVerifying', 'Finishing sign-in…')
            : pasting
              ? t('accounts.googleSignIn.pasteTitle', 'Paste your code')
              : t('accounts.googleSignIn.title', 'Sign in to Antigravity')
        }
      >
        <span role="status">
          <span key={verifying ? 'verifying' : pasting ? 'paste' : 'open'} className={STEP_FADE}>
            {verifying
              ? t('accounts.googleSignIn.verifyDetail', 'Antigravity is checking your code.')
              : pasting
                ? t('accounts.googleSignIn.pasteDetail', "Google shows it once you're signed in.")
                : t(
                    'accounts.googleSignIn.openDetail',
                    'Sign in with Google, then paste the code it gives you.'
                  )}
          </span>
        </span>
      </Header>
      <div ref={body}>
        {pasting ? (
          <PastedCodeForm signIn={signIn} verifying={verifying} inDialog />
        ) : (
          <Button
            // Keyed so it takes the focus once it can be pressed.
            key={ready ? 'ready' : 'starting'}
            autoFocus={!choice && ready}
            onKeyDown={choice ? ignoreHeldKey(undefined) : undefined}
            size="lg"
            variant="composer-primary"
            className="h-11 w-full"
            disabled={!ready}
            onClick={choice?.start ?? openGoogle}
          >
            {opening ? <LoadingSpinner /> : <img src={googleLogo} alt="" className="size-4" />}
            {opening
              ? t('accounts.googleSignIn.opening', 'Opening Google…')
              : t('accounts.googleSignIn.continue', 'Continue with Google')}
          </Button>
        )}
        {choice?.blocked && (
          <p role="status" className="mt-3 text-center text-xs text-muted-foreground">
            {choice.blocked}
          </p>
        )}
        {(pasting || url || otherWays) && (
          <div
            className={cn(
              'mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1',
              // Keeps its room, so the dialog holds still while the code is checked.
              verifying && 'invisible'
            )}
          >
            {(pasting || url) && (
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
            {pasting ? (
              <Button size="xs" variant="ghost-muted" disabled={!url} onClick={openGoogle}>
                {t('accounts.googleSignIn.openAgain', 'Open Google again')}
              </Button>
            ) : (
              otherWays
            )}
          </div>
        )}
      </div>
    </>
  )
}
