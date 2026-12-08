import {
  hermesProfileRoot,
  parseHermesProfileFlag
} from '../../shared/agent-launch/startup/hermes-profile'
import { resolveHermesActiveProfileHome } from './hermes-default-home'
import { structuredAgentCommandPlan } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileIdentityKey } from '../filesystem/file-identity-key'
import { HERMES_TRANSCRIPT_IMPORT } from './hermes-transcript-import'
import {
  writeHooksJsonAsync,
  withHooksJsonPathLock
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { refreshProfileOrcaStatusContent } from './hermes-config-yaml'
import {
  HERMES_PLUGIN_MARKER,
  HERMES_PLUGIN_NAME,
  getPluginInitSource,
  getPluginManifest
} from './hermes-managed-plugin-source'
import { hermesProfileIsLive } from '../../shared/hermes/hermes-active-profile-home'

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function preparePinnedHermesProfile(
  record: AgentSessionRecord,
  settings: () => AgentStatusHooksSettings & Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>,
  botHasProfile: () => boolean
): Promise<void> {
  const pin = record.accountHome
  if (record.provider !== 'hermes' || !isLegacyAgentSessionAccountHome(pin)) {
    return
  }
  const { path: home, hermesProfile: profile } = pin
  if (profile === undefined) {
    await checkLegacyResume(record, home, settings()?.agentCmdOverrides?.hermes, botHasProfile)
    return
  }
  const enabled = () => isAgentStatusHooksEnabledForAgent(settings(), 'hermes')
  const exists =
    profile === 'default'
      ? await stat(home).then(
          (entry) => entry.isDirectory(),
          () => false
        )
      : await hermesProfileIsLive(home)
  if (!exists) {
    throw new Error(`Hermes profile '${profile}' does not exist on this computer.`)
  }
  if (!enabled()) {
    return
  }
  const config = join(home, 'config.yaml')
  const plugin = join(home, 'plugins', HERMES_PLUGIN_NAME)
  const files = [
    [join(plugin, 'plugin.yaml'), getPluginManifest()],
    [join(plugin, '__init__.py'), getPluginInitSource()]
  ] as const
  await withHooksJsonPathLock(config, async () => {
    const raw = await readIfPresent(config)
    const next = refreshProfileOrcaStatusContent(raw, true).content
    if (next === null || !enabled()) {
      return
    }
    const current = await Promise.all(files.map(([file]) => readIfPresent(file)))
    if (current.some((content) => content !== null && !content.includes(HERMES_PLUGIN_MARKER))) {
      return
    }
    for (const [i, [file, content]] of files.entries()) {
      if (current[i] !== content) {
        await writeHooksJsonAsync(
          file,
          {},
          { serialized: content, expectedRaw: current[i], shouldContinue: enabled }
        )
      }
    }
    if (next !== raw) {
      await writeHooksJsonAsync(
        config,
        {},
        { serialized: next, expectedRaw: raw, shouldContinue: enabled }
      )
    }
  })
}

async function checkLegacyResume(
  record: AgentSessionRecord,
  home: string,
  command: string | undefined,
  botHasProfile: () => boolean
): Promise<void> {
  const head = record.providerHandleChain.at(-1)
  if (!head || !botHasProfile()) {
    return
  }
  const root = hermesProfileRoot(home)
  const pinned = fileIdentityKey(home)
  const plan = command?.trim() ? structuredAgentCommandPlan(command) : null
  if (plan && !/^hermes(?:\.exe|\.cmd|\.bat)?$/i.test(basename(plan.program))) {
    throw new Error(
      'Orca cannot verify the profile of this existing Hermes chat with a command wrapper.'
    )
  }
  const profile = parseHermesProfileFlag(plan?.prefixArgs ?? [])
  if (
    profile !== null &&
    fileIdentityKey(profile === 'default' ? root : join(root, 'profiles', profile)) !== pinned
  ) {
    throw new Error(
      'This existing Hermes chat is pinned to a different profile than the Hermes command selects.'
    )
  }
  if (fileIdentityKey(root) !== pinned) {
    return
  }
  // Older root records could have started under a sticky profile. Require the native id in the
  // root store before resuming, even if the current command or active profile selects the root.
  if (profile === null && fileIdentityKey(await resolveHermesActiveProfileHome(home)) !== pinned) {
    throw new Error(
      'This existing Hermes chat is pinned to the root. Switch Hermes back to the default profile to resume it.'
    )
  }
  const stored = await HERMES_TRANSCRIPT_IMPORT.findTranscript({
    store: join(home, 'state.db'),
    providerSessionId: head.handle.nativeId,
    launchEnv: {},
    workspaceCwd: home
  })
  if (!stored) {
    throw new Error('Orca could not find this existing Hermes chat in the default profile.')
  }
}
