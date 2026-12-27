import { GOOGLE_GMAIL_READONLY_CAPABILITY } from '#shared/google/google-connect-types'
import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import {
  googleReadOnlyClientError,
  type LegacyGoogleClient
} from '../../google/google-sign-in-grants'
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

export function legacyGoogleClient(context: RpcContext): LegacyGoogleClient | undefined {
  if (isOlderGooglePhone(context)) {
    return 'phone'
  }
  if (
    context.caller?.kind === 'paired-device' &&
    !context.caller.agent &&
    !context.clientCapabilities?.includes(GOOGLE_GMAIL_READONLY_CAPABILITY)
  ) {
    return 'desktop'
  }
  return undefined
}

export function requireGoogleReadOnlyClient(
  context: RpcContext,
  run: GoogleSetupRun | null | undefined
): void {
  const legacy = legacyGoogleClient(context)
  if (legacy && run?.services?.includes('gmail-readonly')) {
    throw googleReadOnlyClientError(legacy)
  }
}
