import assert from 'node:assert/strict'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
// Chats on any method but a Google account run agy in a home Orca owns (`--gemini-dir`), whose
// settings.json picks the method, so the person's own ~/.gemini login and settings stay untouched.

import { basename, join } from 'node:path'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { resolveAntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  ANTIGRAVITY_API_KEY_MISSING,
  ANTIGRAVITY_API_KEY_UNREADABLE,
  ANTIGRAVITY_CLOUD_PROJECT_MISSING
} from '../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { hostFolderAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import { AcpListingRefused } from '../acp/discovery/acp-listing-refused'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../shared/agent-session/failures/agent-session-failure'
import { hasAntigravityChatApiKey } from './antigravity-chat-api-key-store'
import { envHasGeminiApiKey, envSelectsAgyAdcAuth, envValue } from './antigravity-chat-credential'
import { forceFileStorage, hostEnv } from './agy-discovery-home'
import { privateEntry } from './antigravity-private-file'
import { chmod, unlink } from 'node:fs/promises'
import * as loginCopy from './agy-login-copy'
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import {
  agyUserConfigPath,
  agyUserSettingsPath,
  classifyAgySettingsBytes,
  stagedNonGoogle
} from './agy-non-google-auth'
import {
  clearContainedStaleOverrideAuthState,
  readBoundedUserFile,
  removeContainedSubdirectoryFile,
  writeBoundedUserBytes
} from './antigravity-orca-home-config-sync'
import { restoreSelectedAntigravityAccount } from './native-account-launch'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from './antigravity-chat-home'
import { AntigravitySignInSentence, writeAntigravityChatSettings } from './antigravity-chat-account'
import { resolveAgentPlatformProject } from './antigravity-agent-platform-project'
import {
  AGY_HOME_SKILL_FOLDERS,
  antigravityUserHome,
  copyAntigravityUserRules,
  linkAntigravityUserSkills
} from './antigravity-chat-user-skills'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'

/** Under Orca's data folder: new chats on any method but a Google account run here. */
export const ANTIGRAVITY_AGY_CHAT_HOME_FOLDER = 'antigravity-agy-chat'
const VARIABLE = 'GEMINI_HOME'
const ORCA_HOME_FOLDERS = [ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_CHAT_HOME_FOLDER]

export function antigravityAgyOrcaAccountHome(stateDirectory: string): AgentSessionAccountHome {
  return { variable: VARIABLE, path: join(stateDirectory, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER) }
}

/** The Orca home `home` is: this one, or the one Orca's retired server kept its chats in, which
 *  agy reads in place. */
export function antigravityOrcaHomeFolder(home: AgentSessionAccountHome): string | null {
  if (!isLegacyAgentSessionAccountHome(home) || home.variable !== VARIABLE) {
    return null
  }
  const name = home.path.split(/[\\/]+/).findLast(Boolean)
  return name && ORCA_HOME_FOLDERS.includes(name) ? name : null
}

export function isAntigravityAgyOrcaAccountHome(home: AgentSessionAccountHome): boolean {
  return antigravityOrcaHomeFolder(home) !== null
}

/** Points agy at the home instead of ~/.gemini; it reads settings.json from the app data folder. */
export function agyOrcaHomeArgs(home: AgentSessionAccountHome): string[] {
  return isLegacyAgentSessionAccountHome(home)
    ? ['--gemini-dir', home.path, '--app-data-dir', ANTIGRAVITY_ACP_HOME]
    : []
}

// Sign in opens Settings, where the method and key are.
function refusal(text: string, purpose: 'chat' | 'listing'): Error {
  if (purpose === 'listing') {
    return new AcpListingRefused(text)
  }
  const refused = new AgentSessionAcquisitionRefusal(text, 'notSignedIn', 'managed')
  const detail = providerDiagnostic(text, 'person')
  return detail ? withProviderDiagnostic(refused, detail) : refused
}

async function missingKey(): Promise<string> {
  return (await hasAntigravityChatApiKey())
    ? ANTIGRAVITY_API_KEY_UNREADABLE
    : ANTIGRAVITY_API_KEY_MISSING
}

/** Validates credentials for a saved API-key or Agent Platform override on agy's own home. */
export async function prepareAntigravityOverrideAuth(
  env: Readonly<Record<string, string>>,
  auth: AntigravityChatAuthConfig,
  purpose: 'chat' | 'listing' = 'chat'
): Promise<void> {
  if (auth.method === 'gemini-api-key' && !envHasGeminiApiKey(env)) {
    throw refusal(await missingKey(), purpose)
  }
  if (auth.method === 'agent-platform') {
    const { project } = await resolveAgentPlatformProject(auth, env)
    if (!project) {
      throw purpose === 'listing'
        ? new AcpListingRefused(ANTIGRAVITY_CLOUD_PROJECT_MISSING)
        : new AntigravitySignInSentence(ANTIGRAVITY_CLOUD_PROJECT_MISSING)
    }
  }
}

const isGoogle = (method: AntigravityChatAuthConfig['method']): boolean =>
  method === 'oauth-personal' || method === 'oauth-business'

/** Wraps credential-boundary errors as `AcpListingRefused` during model/command discovery so a
 *  listing never proceeds on stale settings, gateway config, or OAuth tokens. */
function failListingBoundary(purpose: 'chat' | 'listing', error: unknown): never {
  if (purpose === 'listing' && !(error instanceof AcpListingRefused)) {
    const message = error instanceof Error ? error.message : String(error)
    throw new AcpListingRefused(
      `Antigravity account files could not be prepared for listing: ${message}`,
      { cause: error }
    )
  }
  throw error
}

/** An Orca home's binding: before every start or listing, settings.json for the saved method and
 *  that method's credential. A key chat without a key is refused: agy would fall back to its own
 *  saved login. A Google method uses agy's login; gcloud's ADC is agy's to find. */
function orcaHomeAccount(folderName: string, namingSource?: string): AcpAccountBinding {
  const role = namingSource ? 'naming' : 'chat'
  const folder = hostFolderAccountBinding(VARIABLE, folderName, [ANTIGRAVITY_ACP_HOME])
  const binding = (home: string, app: string, check: () => Promise<void>): AcpAccountBinding => ({
    ...folder,
    prepare: async (env, config, assertCurrent, purpose = 'chat', envToDelete, invocation) => {
      const auth = resolveAntigravityChatAuthConfig(config)
      // Only the final launch env counts: a saved key that didn't decrypt into it leaves agy keyless.
      if (auth.method === 'gemini-api-key' && !envHasGeminiApiKey(env)) {
        throw refusal(await missingKey(), purpose)
      }
      if (!agyProfileRoutingEnabled()) {
        await folder.prepare?.(env)
      }
      const user = antigravityUserHome(env)
      const personalChat = role === 'chat' && auth.method === 'oauth-personal'
      if (role === 'chat') {
        await (agyProfileRoutingEnabled()
          ? copyAntigravityUserSkills(home, join(user, '.gemini'), AGY_HOME_SKILL_FOLDERS)
          : linkAntigravityUserSkills(home, user, process.platform, AGY_HOME_SKILL_FOLDERS))
        // agy reads the user's rules from its home, as from ~/.gemini.
        await copyAntigravityUserRules(home, user)
      }
      let userConfigBytes: Buffer | null = null
      let syncedCustomSettings = false
      try {
        if (personalChat) {
          userConfigBytes = await readBoundedUserFile(agyUserConfigPath(user))
          await (userConfigBytes
            ? writeBoundedUserBytes(home, 'config', 'config.json', userConfigBytes, assertCurrent)
            : removeContainedSubdirectoryFile(home, 'config', 'config.json', assertCurrent))
        } else {
          await removeContainedSubdirectoryFile(home, 'config', 'config.json', assertCurrent)
        }
        if (personalChat) {
          // Read and classify one settings snapshot so an edit cannot slip between check and copy.
          let userSettingsBytes: Buffer | null
          try {
            userSettingsBytes = await readBoundedUserFile(agyUserSettingsPath(user))
          } catch (cause) {
            throw new AntigravitySignInSentence(
              'Antigravity settings at ~/.gemini/antigravity-cli/settings.json could not be read. Fix or remove that file and try again.',
              { cause }
            )
          }
          if (userSettingsBytes !== null) {
            const settingsState = classifyAgySettingsBytes(userSettingsBytes)
            if (settingsState === 'unusable') {
              throw new AntigravitySignInSentence(
                'Antigravity settings at ~/.gemini/antigravity-cli/settings.json could not be read. Fix or remove that file and try again.'
              )
            }
            if (settingsState === 'nonGoogle') {
              syncedCustomSettings = await writeBoundedUserBytes(
                home,
                ANTIGRAVITY_ACP_HOME,
                'settings.json',
                userSettingsBytes,
                assertCurrent
              )
            }
          }
        }
        if (!syncedCustomSettings) {
          await check()
          await writeAntigravityChatSettings(home, auth, env, assertCurrent, app)
        }
      } catch (error) {
        assertCurrent?.()
        failListingBoundary(purpose, error)
      }
      if (role === 'chat' && isGoogle(auth.method) && purpose !== 'listing') {
        await clearContainedStaleOverrideAuthState(home, ANTIGRAVITY_ACP_HOME)
      }
      // Google chats here use agy's login too, so they (and their listings) follow the selected
      // account like terminals; naming runs have their own home and leave agy's login alone.
      const login =
        role === 'chat' && isGoogle(auth.method)
          ? agyProfileRoutingEnabled()
            ? { key: '', target: '' }
            : await restoreSelectedAntigravityAccount(env, envToDelete, invocation)
          : undefined
      await check()
      const childEnv = resolveProviderChildEnv({ env: hostEnv(env), envToDelete }, process.env)
      const nonGooglePersonal =
        personalChat &&
        (syncedCustomSettings ||
          Boolean(envValue(childEnv, 'AGY_LLM_GATEWAY_URL')?.trim()) ||
          envSelectsAgyAdcAuth(childEnv) ||
          (await stagedNonGoogle(childEnv, undefined, userConfigBytes ?? undefined)))
      const google = isGoogle(auth.method) && !nonGooglePersonal
      const copied = await loginCopy.copyAgyLoginIntoAppDataDir(
        app,
        user,
        google,
        childEnv,
        role === 'chat'
      )
      if (copied === 'pending') {
        const error = new Error('Antigravity is switching accounts; try again in a moment.')
        failListingBoundary(purpose, error)
      }
      // Non-Google listings must never proceed if a stale OAuth token copy could not be removed.
      if (!copied && purpose === 'listing' && !google) {
        throw new AcpListingRefused("agy's login file could not be cleared from the chat home")
      }
      // A fresh naming home has no earlier copy to fall back on.
      if (!copied && role === 'naming') {
        throw new Error("agy's login could not be copied into the naming home")
      }
      if (namingSource) {
        await check()
        await shareAntigravityInstallationId(namingSource, app)
      }
      return login
    }
  })
  return {
    ...folder,
    prepare: async (...args) => {
      const path = args[0][VARIABLE]
      assert(path, 'Missing Antigravity home')
      const app = join(path, ANTIGRAVITY_ACP_HOME)
      const run = (home: string, dir: string, check = async () => {}) =>
        binding(home, dir, check).prepare!(...args)
      if (!agyProfileRoutingEnabled()) {
        return run(path, app)
      }
      const result = await loginCopy
        .withPrivateDestination(path, (home, verify) =>
          loginCopy.withPrivateDestination(join(home, ANTIGRAVITY_ACP_HOME), async (dir, check) => {
            await chmod(home, 0o700)
            await chmod(dir, 0o700)
            await loginCopy.withPrivateDestination(join(home, 'config'), async (config) => {
              const skills = [config, home, dir].map((d) => join(d, 'skills'))
              for (const path of [join(dir, 'settings.json'), ...skills]) {
                const e = await privateEntry(path)
                if (e?.isSymbolicLink() || (e?.isFile() && e.nlink > 1n)) {
                  await unlink(path)
                }
              }
            })
            return run(home, dir, () => verify().then(check))
          })
        )
        .catch((error) => failListingBoundary(args[3] ?? 'chat', error))
      forceFileStorage(args[0])
      return result
    }
  }
}

export const antigravityAgyOrcaAccount = orcaHomeAccount(ANTIGRAVITY_AGY_CHAT_HOME_FOLDER)

/** Chats Orca's retired server started; agy resumes them in place. */
export const antigravityLegacyOrcaAccount = orcaHomeAccount(ANTIGRAVITY_CHAT_HOME_FOLDER)

/** A chat-naming run's own home, removed with everything agy kept there once agy exits: the chat's
 *  sign-in method, login and installation_id, without its skills, rules or account restore. */
export function antigravityAgyNamingAccount(
  home: string,
  chatAppDataDir: string
): AcpAccountBinding {
  return {
    ...orcaHomeAccount(basename(home), chatAppDataDir),
    resolve: async () => ({ variable: VARIABLE, path: home })
  }
}
