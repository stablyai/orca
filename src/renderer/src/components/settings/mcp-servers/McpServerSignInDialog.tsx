// Orca's own sign-in to a host server: "Finish in your browser" while the host waits for it. On this
// computer the browser comes back to the host's listener; on a remote host from Desktop, a local
// loopback listener catches the return and relays the query; on a paired web client (or if binding
// fails), its address is pasted back.
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { BotToolLogo } from '@/components/bots/apps/BotToolLogo'
import {
  BotAppBrowserWait,
  BotAppOutcome,
  BotAppStepHeader
} from '@/components/bots/apps/BotAppStepParts'
import { SignInAddressPaste } from '@/components/bots/tools/SignInAddressPaste'
import { botToolErrorMessage } from '@/components/bots/tools/bot-tools-client'
import { BotToolPasteRefused } from '@/components/bots/tools/bot-tool-host-sign-in'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { openBotToolSignInPage as openPage } from '@/lib/bots/settings/bot-tool-sign-in-state'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  botToolSignInFailureWords,
  botToolSignInPastedQuery,
  type BotToolSignInAttemptView
} from '../../../../../shared/bot-tool-sign-in'
import {
  cancelMcpServerSignIn,
  finishMcpServerSignIn,
  startMcpServerSignIn,
  waitMcpServerSignIn
} from '@/runtime/mcp-servers/mcp-servers-client'
import {
  openOwnedRemoteLoopback,
  type OwnedRemoteLoopbackHandle
} from '@/runtime/mcp-servers/remote-oauth-loopback'
import type { OauthLoopbackOutcome } from '../../../../../shared/oauth-loopback-ipc'
import { finishRelayedMcpSignIn } from './mcp-server-sign-in-relay'
import { mcpServerTitle } from './mcp-server-words'
import { useStableMcpTarget } from './use-mcp-servers'

export type McpSignInServer = { id: string; name: string; detail: string }

type Phase =
  | { kind: 'starting' }
  | { kind: 'waiting'; view: Extract<BotToolSignInAttemptView, { state: 'waiting' }> }
  | { kind: 'finishing' }
  | { kind: 'failed'; line: string }

// A dropped connection retries the wait this often; the attempt lives on the host until it expires.
const RETRY_MS = 2_000

/** The host answered, and will keep refusing: MCP servers went off there, or the server went. */
function hostRefuses(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    (error.code === 'mcp_server_gone' || error.code === 'mcp_servers_off')
  )
}

/** Terminal wait errors that retrying cannot fix (flow ended/gone, invalid params, forbidden). */
function isTerminalWaitError(error: unknown): boolean {
  if (isMethodMissing(error, HOSTS_BEFORE.v1_4_278)) {
    return true
  }
  if (!(error instanceof RuntimeRpcCallError)) {
    return false
  }
  if (
    error.code === 'invalid_argument' ||
    error.code === 'forbidden' ||
    error.code === 'unauthorized' ||
    error.code === 'mcp_servers_not_yet' ||
    error.code === 'mcp_server_no_sign_in'
  ) {
    return true
  }
  return error.code === 'runtime_error' && /no longer active/i.test(error.message)
}

function SignInFlow({
  target: givenTarget,
  hostName,
  server,
  onRetry,
  onClose,
  onDraftChange
}: {
  target: RuntimeClientTarget
  hostName: string
  server: McpSignInServer
  onRetry: () => void
  onClose: () => void
  onDraftChange: (dirty: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const target = useStableMcpTarget(givenTarget)
  const title = mcpServerTitle(server.name)
  const remote = target.kind === 'environment' || isPairedWebClientWindow()
  const canCatchLocally =
    target.kind === 'environment' &&
    !isPairedWebClientWindow() &&
    window.api?.oauthLoopback !== undefined
  const [showPaste, setShowPaste] = useState(remote && !canCatchLocally)
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' })
  const flowRef = useRef<string | null>(null)
  const loopbackRef = useRef<OwnedRemoteLoopbackHandle | null>(null)
  const callbackReceivedRef = useRef(false)
  // Keep display callbacks/strings in refs so re-renders never restart sign-in and open another tab.
  const closeRef = useRef(onClose)
  const tRef = useRef(t)
  const hostNameRef = useRef(hostName)
  const titleRef = useRef(title)
  useEffect(() => {
    closeRef.current = onClose
    tRef.current = t
    hostNameRef.current = hostName
    titleRef.current = title
  }, [onClose, t, hostName, title])
  const serverId = server.id
  useEffect(() => {
    let live = true
    let settledOutcome: OauthLoopbackOutcome | null = null
    const fail = (line: string): void => {
      if (!live) {
        return
      }
      live = false
      loopbackRef.current?.cancel()
      loopbackRef.current = null
      setPhase({ kind: 'failed', line })
    }
    const follow = async (flowId: string, revision: number, expiresAt: number): Promise<void> => {
      while (live) {
        let view: BotToolSignInAttemptView
        try {
          view = await waitMcpServerSignIn(target, flowId, revision)
        } catch (error) {
          if (hostRefuses(error) || isTerminalWaitError(error)) {
            flowRef.current = null
            fail(botToolErrorMessage(error))
            return
          }
          // A dropped connection retries until the attempt would have expired; the host forgets it then.
          if (Date.now() > expiresAt) {
            flowRef.current = null
            fail(botToolSignInFailureWords('expired', hostNameRef.current, tRef.current))
            return
          }
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
          continue
        }
        if (!live) {
          return
        }
        revision = view.revision
        if (view.state === 'done') {
          flowRef.current = null
          settledOutcome = { ok: true }
          toast.success(
            tRef.current('settings.mcpServers.signedInToast', 'Signed in to {{name}}', {
              name: titleRef.current
            })
          )
          closeRef.current()
          return
        }
        if (view.state === 'failed') {
          flowRef.current = null
          const line = botToolSignInFailureWords(view, hostNameRef.current, tRef.current)
          settledOutcome = { ok: false, line }
          fail(line)
          return
        }
        setPhase(
          view.state === 'waiting' && !callbackReceivedRef.current
            ? { kind: 'waiting', view }
            : { kind: 'finishing' }
        )
      }
    }
    callbackReceivedRef.current = false
    const start = async (): Promise<void> => {
      let loopback: OwnedRemoteLoopbackHandle | null = null
      if (canCatchLocally) {
        loopback = await openOwnedRemoteLoopback()
        if (!live) {
          loopback?.cancel()
          return
        }
        loopbackRef.current = loopback
      }
      const view = await startMcpServerSignIn(
        target,
        serverId,
        remote ? 'paste' : 'routed',
        loopback?.port
      )
      if (!live) {
        loopback?.cancel()
        cancelMcpServerSignIn(target, view.flowId)
        return
      }
      if (view.state === 'failed') {
        loopback?.cancel()
        fail(botToolSignInFailureWords(view, hostNameRef.current, tRef.current))
        return
      }
      if (view.state !== 'waiting') {
        loopback?.cancel()
        return
      }
      flowRef.current = view.flowId
      let relayed = false
      let listenerEnded = false
      if (loopback) {
        relayed = await loopback.armForAttempt(
          view,
          ({ query }) => {
            callbackReceivedRef.current = true
            if (live) {
              setPhase({ kind: 'finishing' })
            }
            return finishRelayedMcpSignIn({
              target,
              flowId: view.flowId,
              query,
              expiresAt: view.expiresAt,
              retryMs: RETRY_MS,
              isLive: () => live,
              getSettledOutcome: () => settledOutcome,
              isTerminalWaitError: (error) => hostRefuses(error) || isTerminalWaitError(error),
              failureWords: (code) =>
                botToolSignInFailureWords(code, hostNameRef.current, tRef.current),
              onTerminalError: (message, cancelHost) => {
                if (flowRef.current === view.flowId) {
                  flowRef.current = null
                  if (cancelHost) {
                    cancelMcpServerSignIn(target, view.flowId)
                  }
                }
                fail(message)
              }
            })
          },
          () => {
            listenerEnded = true
            if (live && !callbackReceivedRef.current) {
              setShowPaste(true)
            }
          }
        )
        if (!live) {
          loopback.cancel()
          cancelMcpServerSignIn(target, view.flowId)
          return
        }
      }
      setShowPaste(remote && (!relayed || listenerEnded))
      openPage(view.authorizationUrl)
      setPhase({ kind: 'waiting', view })
      void follow(view.flowId, view.revision, view.expiresAt)
    }
    void start().catch((error: unknown) => {
      loopbackRef.current?.cancel()
      loopbackRef.current = null
      fail(botToolErrorMessage(error))
    })
    return () => {
      live = false
      loopbackRef.current?.cancel()
      loopbackRef.current = null
      // Closing here ends a remote sign-in whose local catcher or paste surface is gone.
      if (flowRef.current && remote && !callbackReceivedRef.current) {
        cancelMcpServerSignIn(target, flowRef.current)
      }
    }
  }, [target, serverId, remote, canCatchLocally])

  const logo = <BotToolLogo name={server.name} detail={server.detail} size="lg" />
  if (phase.kind === 'starting') {
    return (
      <BotAppOutcome
        logo={logo}
        title={t('settings.mcpServers.signInStarting', 'Starting sign-in…')}
        line={
          <span className="inline-flex items-center gap-1.5">
            <Loader2 className="size-3.5 animate-spin" />
            {t('settings.mcpServers.signInChecking', 'Checking {{app}}…', { app: title })}
          </span>
        }
        actions={
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('bots.apps.close', 'Close')}
          </Button>
        }
      />
    )
  }
  if (phase.kind === 'failed') {
    return (
      <BotAppOutcome
        logo={logo}
        badge="failed"
        title={t('bots.apps.couldNotSignIn', 'Couldn’t sign in to {{app}}', { app: title })}
        line={phase.line}
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('bots.apps.close', 'Close')}
            </Button>
            <Button size="sm" onClick={onRetry}>
              {t('bots.composio.tryAgain', 'Try again')}
            </Button>
          </>
        }
      />
    )
  }
  const waiting = phase.kind === 'waiting' ? phase.view : null
  return (
    <BotAppBrowserWait
      logo={logo}
      line={
        phase.kind === 'finishing'
          ? t('bots.toolApp.finishing', 'Finishing sign-in…')
          : t('bots.apps.signInAllow', 'Sign in to {{app}} and allow access.', { app: title })
      }
      onClose={onClose}
      onOpenAgain={waiting ? () => openPage(waiting.authorizationUrl) : undefined}
      footer={
        showPaste && waiting ? (
          <SignInAddressPaste
            hint={t(
              'components.bots.toolSignIn.pasteLanded',
              'After you sign in, paste the address you landed on.'
            )}
            onFinish={async (address) => {
              const query = botToolSignInPastedQuery(address, waiting)
              if (!query) {
                throw new BotToolPasteRefused(
                  t('settings.mcpServers.pasteRefused', 'That address isn’t from this sign-in.')
                )
              }
              await finishMcpServerSignIn(target, waiting.flowId, query)
            }}
            onDraftChange={onDraftChange}
            describeError={botToolErrorMessage}
          />
        ) : null
      }
    />
  )
}

/** Open while `server` is set; each opening starts a new sign-in. */
export function McpServerSignInDialog({
  target,
  hostName,
  server,
  onClose
}: {
  target: RuntimeClientTarget
  hostName: string
  server: McpSignInServer | null
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [attempt, setAttempt] = useState(0)
  const [hasSignInDraft, setHasSignInDraft] = useState(false)
  const close = useCallback(() => {
    setHasSignInDraft(false)
    onClose()
  }, [onClose])
  const onDraftChange = useCallback((dirty: boolean) => {
    setHasSignInDraft(dirty)
  }, [])
  return (
    <Dialog open={server !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent
        size="flush"
        showCloseButton={false}
        aria-describedby={undefined}
        className="sm:max-w-115"
        onInteractOutside={preventOutsideDismissWhenDirty(() => hasSignInDraft)}
      >
        <DialogTitle className="sr-only">
          {t('bots.connectors.finishInBrowser', 'Finish in your browser')}
        </DialogTitle>
        <BotAppStepHeader onClose={close} />
        {server ? (
          <SignInFlow
            key={`${server.id}:${attempt}`}
            target={target}
            hostName={hostName}
            server={server}
            onRetry={() => {
              setHasSignInDraft(false)
              setAttempt((value) => value + 1)
            }}
            onClose={close}
            onDraftChange={onDraftChange}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
