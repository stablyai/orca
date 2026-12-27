import { GOOGLE_GMAIL_READONLY_CAPABILITY } from '#shared/google/google-connect-types'
import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import type { RpcContext } from './core'

type GooglePhoneContext = Pick<RpcContext, 'clientKind' | 'callerScope' | 'clientCapabilities'>

function isGooglePhone(context: GooglePhoneContext): boolean {
  return (
    context.clientKind === 'mobile' ||
    context.callerScope?.kind === 'mobile' ||
    (context.callerScope?.kind === 'bot-share' && context.callerScope.chatOnly === true)
  )
}

export function isOlderGooglePhone(context: GooglePhoneContext): boolean {
  return (
    isGooglePhone(context) &&
    !context.clientCapabilities?.includes(GOOGLE_GMAIL_READONLY_CAPABILITY)
  )
}

export function requireGoogleReadOnlyPhone(
  context: RpcContext,
  run: GoogleSetupRun | null | undefined
): void {
  if (isOlderGooglePhone(context) && run?.services?.includes('gmail-readonly')) {
    throw new HostCopyError('googleReadOnlyPhoneUpdateRequired')
  }
}
