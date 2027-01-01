import { isDeepStrictEqual } from 'node:util'
import {
  withCodexResumePermission,
  type CodexResumePermission
} from '#shared/agent-launch/permissions/agent-full-access-args'
import { allowedAgentPermission } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { resolveAgentPermission } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { isRecord } from '#shared/validation/record'
import { parseCodexRolloutThreadId } from '../../../codex/history/rollouts/codex-rollout-thread-id'
import { readLastTranscriptRecord } from '../../../native-chat/transcript-streaming/transcript-last-record'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

type ThreadPermissionInput = Pick<
  PtySpawnLaunchOptionsInput,
  'codexRuntime' | 'expectedWslDistro' | 'getSettings'
> & {
  args: Pick<PtySpawnLaunchOptionsInput['args'], 'connectionId' | 'resumeProviderSession'>
}

const READ_ONLY_PROFILE = {
  type: 'managed',
  file_system: {
    type: 'restricted',
    entries: [{ path: { type: 'special', value: { kind: 'root' } }, access: 'read' }]
  },
  network: 'restricted'
}

/**
 * A resumed Codex restores its thread's permission, but starts the next thread (`/clear`, `/new`)
 * from config.toml: Full access is lost there and Ask can turn into more (#77399). Naming what the
 * thread has now changes nothing in it and keeps the next one the same, as before the restart.
 */
export async function withCodexThreadPermission(
  input: ThreadPermissionInput,
  command: string | undefined,
  agent: string | undefined,
  shell: AgentStartupShell
): Promise<string | undefined> {
  const session = normalizeAgentProviderSession(input.args.resumeProviderSession)
  const rolloutPath = session?.transcriptPath?.trim()
  if (
    !command ||
    agent !== 'codex' ||
    !rolloutPath ||
    // SSH rollouts live on their host, a WSL guest's in its distro.
    input.args.connectionId ||
    input.codexRuntime === 'wsl' ||
    input.expectedWslDistro ||
    isWslUncPath(rolloutPath) ||
    // `/review` can report its own rollout for the thread it reviews.
    parseCodexRolloutThreadId(rolloutPath)?.threadId !== session?.id.toLowerCase()
  ) {
    return command
  }
  const permission = await readThreadPermission(rolloutPath)
  const given = resolveAgentPermission('codex', input.getSettings?.()).choice
  // The next thread must not get more than Orca now gives Codex.
  if (
    !permission ||
    (permission === 'full-access' && allowedAgentPermission(given) !== 'full-access')
  ) {
    return command
  }
  return withCodexResumePermission(command, shell, permission)
}

async function readThreadPermission(rolloutPath: string): Promise<CodexResumePermission | null> {
  const plainPath = rolloutPath.replace(/\.zst$/, '')
  const settings = await readLastTranscriptRecord(plainPath, recordedSettings)
    .catch(() => readLastTranscriptRecord(`${plainPath}.zst`, recordedSettings))
    .catch(() => null)
  const profile = settings?.permission_profile
  if (settings?.approval_policy === 'never') {
    return isRecord(profile) && profile.type === 'disabled' ? 'full-access' : null
  }
  // Any other profile can hold folders and network rules that no option states.
  return settings?.approval_policy === 'on-request' &&
    settings.approvals_reviewer === 'user' &&
    isDeepStrictEqual(profile, READ_ONLY_PROFILE)
    ? 'ask'
    : null
}

/** Codex 0.146+ records a thread's settings with every turn and with every change made between them. */
function recordedSettings(line: Buffer): Record<string, unknown> | null {
  if (!line.includes('"thread_settings_applied"')) {
    return null
  }
  try {
    const record: unknown = JSON.parse(line.toString('utf8'))
    const event = isRecord(record) && isRecord(record.payload) ? record.payload : null
    return event?.type === 'thread_settings_applied' && isRecord(event.thread_settings)
      ? event.thread_settings
      : null
  } catch {
    return null
  }
}
