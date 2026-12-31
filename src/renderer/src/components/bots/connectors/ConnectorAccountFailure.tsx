// An account section in Settings › Bots whose read failed: Sign in when this computer is signed out,
// otherwise Try again. A paired server's sign-in is its own, so it never gets this desktop's Sign in.
import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { refreshBotDiscord } from '@/lib/bot-discord-state'
import { refreshBotGitHub } from '@/lib/bot-github-state'
import { refreshBotLinear } from '@/lib/bot-linear-state'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { OrcaCloudSignInLine } from './orca-cloud-sign-in'
import { useOrcaCloudSignedOut } from './orca-cloud-signed-out'

export function ConnectorAccountFailure({
  hostId,
  view,
  error,
  message,
  retryLabel,
  onRetry
}: {
  hostId: ExecutionHostId
  /** The failed read itself: every read is a new object. */
  view: object
  error: string
  message: string
  retryLabel: string
  onRetry: () => unknown
}): React.JSX.Element {
  const signedOut = useOrcaCloudSignedOut(hostId)
  const refused = error === BOT_SLACK_DESKTOP_ERRORS.signedOut
  // A read refused while signed out keeps its Sign in until the next read lands, not Try again.
  const [signedOutView, setSignedOutView] = useState<object | null>(null)
  if (signedOut && refused && signedOutView !== view) {
    setSignedOutView(view)
  }
  if (refused && (signedOut || signedOutView === view)) {
    return (
      <OrcaCloudSignInLine
        text={message}
        // All three: signing in again to the same account changes no account id they would follow.
        onSignedIn={() =>
          Promise.all([
            refreshBotLinear(hostId),
            refreshBotDiscord(hostId),
            refreshBotGitHub(hostId)
          ])
        }
      />
    )
  }
  return (
    <div className="flex items-center gap-3">
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">{message}</p>
      <Button size="sm" variant="outline" onClick={() => void onRetry()}>
        {retryLabel}
      </Button>
    </div>
  )
}
