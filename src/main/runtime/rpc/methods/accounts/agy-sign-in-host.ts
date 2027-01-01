import { isAbsolute } from 'node:path'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { AGY_HOST_SELECTION } from '../../../../antigravity/accounts/agy-account-selection'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'
import * as chatBackend from './antigravity-chat-backend'
import { reconcileAgyLoginWatchAfterInAppSignIn } from '../../../../antigravity/login/agy-login-change-watch'
import type { AntigravityChatSignInHost } from '../../../../antigravity/chat/antigravity-chat-sign-in'
import * as loginChange from './agy-login-change'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../../agent-session/launch/structured-agent-launch-support'
import { acpHostBackendInput } from '../../../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/acp/antigravity-acp-launch-spec'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { antigravityLaunchSettingsSignature } from '../../../../antigravity/acp/antigravity-host-acp-version'
import { agyGoogleSignInEnv } from '../../../../antigravity/chat/antigravity-chat-credential'
import { assertHostCredentialAuthority } from '../../../../antigravity/credentials/agy-launch-credential-authority'
import { resolveAgySignInProxyEnv } from './agy-sign-in-proxy'

type SignInSelectionSlot = {
  readReplacing: () => string | null
  clear: () => void
  saveCurrent: () => Promise<boolean>
}

/** Signs agy in where chats on agy's own home run it, with their environment. */
export function createAgySignInHost(
  runtime: OrcaRuntimeService,
  selection: SignInSelectionSlot,
  intent?: string,
  profile?: AntigravityChatSignInHost['profile']
): AntigravityChatSignInHost {
  const launchSignature = () =>
    antigravityLaunchSettingsSignature(runtime.parts.host.requireStore().getSettings())
  let startedLaunch: string | null = null
  let startedEnv: { env: Record<string, string>; envToDelete: readonly string[] } | null = null
  const launchMatches = () => startedLaunch === null || launchSignature() === startedLaunch
  return {
    profile,
    agy: async (signal) => {
      // A launch restore that began before this sign-in finishes writing before agy's login can.
      if (!profile) {
        await (await getAntigravityAccountService({ runtime: 'host' })).settled()
      }
      const settings = runtime.parts.host.requireStore().getSettings()
      startedLaunch = launchSignature()
      const shell = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
      const input = await acpHostBackendInput(
        ANTIGRAVITY_LAUNCH_SPEC,
        shell,
        getProfileUserDataPath(),
        settings,
        // While an older own agy (>= 1.5.5) is installed, it owns shared sign-in so terminals can read it.
        { preferOlderOwn: !profile }
      )
      if (input?.commandResolutionError) {
        throw input.commandResolutionError
      }
      if (!input || !isAbsolute(input.command)) {
        throw new Error('agy is not installed on this host. Install it, then sign in again.')
      }
      const env = agyGoogleSignInEnv(input.env, input.envToDelete)
      // A login agy keeps elsewhere (another home, store or slot) would be saved as the host's own.
      if (!profile && intent === 'changeAccount') {
        await assertHostCredentialAuthority(env, input)
      }
      // agy is a Go CLI that ignores OS system proxies (e.g. Windows WinINET); forward Settings or OS proxy env.
      const { env: signInEnv, proxyFallbackReason } = await resolveAgySignInProxyEnv(
        env,
        {
          httpProxyUrl: settings.httpProxyUrl,
          httpProxyBypassRules: settings.httpProxyBypassRules
        },
        signal
      )
      if (!profile) {
        // agy's sign-in rewrites the keychain item in place (keeping `cdat`), so unname the old login first.
        await loginChange.forgetAgyLoginRead(true)
        startedEnv = { env: input.env, envToDelete: input.envToDelete }
      }
      return {
        command: input.command,
        prefixArgs: input.prefixArgs,
        env: signInEnv,
        ...(proxyFallbackReason ? { proxyFallbackReason } : {})
      }
    },
    beforeSignedIn: (invocation) => {
      if (!launchMatches()) {
        selection.clear()
        loginChange.forgetAgyLogin(runtime.parts.host)
        chatBackend.restartIdleAgyChats({ runtime: 'host' })
        return false
      }
      loginChange.forgetAgyLogin(runtime.parts.host, {
        signedIn: true,
        ...invocation,
        ...startedEnv
      })
      // A new login with no new selection: idle chats start again on it.
      chatBackend.restartIdleAgyChats({ runtime: 'host' })
      return true
    },
    signedIn: async (completedIntent) => {
      if (profile) {
        if (!profile.accountId) {
          AGY_HOST_SELECTION.commitPick()
        }
        const id = AGY_HOST_SELECTION.current()
        if (id && (!profile.accountId || profile.accountId === id)) {
          AGY_HOST_SELECTION.noteVerifiedLogin(id, { repaired: true })
          loginChange.forgetAgyLogin(runtime.parts.host, { signedIn: true })
          chatBackend.restartIdleAgyChats({ runtime: 'host' })
        }
        void loginChange.refreshAntigravityUsageAfterSignIn(runtime, null)
        return
      }
      const outgoing = completedIntent === 'changeAccount' ? selection.readReplacing() : null
      await loginChange.forgetAgyLoginRead()
      const saved = completedIntent === 'changeAccount' ? await selection.saveCurrent() : true
      await reconcileAgyLoginWatchAfterInAppSignIn()
      void loginChange.refreshAntigravityUsageAfterSignIn(runtime, outgoing)
      if (!saved) {
        throw new Error("agy's current login wasn't saved")
      }
    },
    afterFailedSignIn: () => loginChange.forgetAgyLoginRead()
  }
}
