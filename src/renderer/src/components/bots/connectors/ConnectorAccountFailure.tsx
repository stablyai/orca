// An account section in Settings › Bots whose read failed: Sign in when this computer is signed out,
// otherwise Try again. A paired server's sign-in is its own, so it never gets this desktop's Sign in.
import React from 'react'
import { Button } from '@/components/ui/button'
import { BOT_SLACK_DESKTOP_ERRORS } from '#shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { OrcaCloudSignInLine } from './orca-cloud-sign-in'
import { useOrcaCloudSignedOut } from './orca-cloud-signed-out'

export function ConnectorAccountFailure({
  hostId,
  error,
  message,
  retryLabel,
  onRetry
}: {
  hostId: ExecutionHostId
  error: string
  message: string
  retryLabel: string
  onRetry: () => unknown
}): React.JSX.Element {
  const signedOut = useOrcaCloudSignedOut(hostId)
  if (signedOut && error === BOT_SLACK_DESKTOP_ERRORS.signedOut) {
    // No re-read to ask for: signing in by any route re-reads these (connector-host-state).
    return <OrcaCloudSignInLine text={message} />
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
