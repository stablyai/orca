import { useEffect, useState } from 'react'
import { OnboardingInlineCommandTerminal } from '../../../onboarding/OnboardingInlineCommandTerminal'
import { readAgentInstallerProgress } from '@/components/native-chat/host-access/native-chat-host-command-terminal'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { HostAccountSignInProvider } from '#shared/agent-accounts/host-account-sign-in-types'
import { agentSessionInstallCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'

const LOOK_AGAIN_MS = 3_000
// Codex's installer ends by asking whether to start Codex, and would wait there.
const RUN_AT_ONCE = { env: { CODEX_NON_INTERACTIVE: '1' } }

/** Runs the maker's installer on this computer at once; closing it stops the installer. */
export default function InstallerTerminal({
  agent,
  label,
  attempt,
  running,
  onEnded
}: {
  agent: HostAccountSignInProvider
  label: string
  attempt: number
  running: boolean
  onEnded: () => void
}): React.JSX.Element | null {
  // Mounting runs the command, so a terminal first shown after its run stays away.
  const [ran] = useState(running)
  const t = useTranslate()
  const name = t('accounts.directory.installerTerminal', '{{agent}} CLI', { agent: label })
  const command = agentSessionInstallCommand(agent, isWindowsUserAgent() ? 'win32' : 'linux')
  const worktreeId = brandEphemeralSetupTerminalWorktreeId(`account-${agent}-${attempt}`, null)
  // Some shells don't report a finished command, so look at the terminal as well.
  useEffect(() => {
    if (!running) {
      return
    }
    const createdAt = Date.now()
    return installWindowVisibilityInterval({
      run: () => {
        const tab = useAppStore.getState().tabsByWorktree[worktreeId]?.at(-1)
        if (tab) {
          void readAgentInstallerProgress(worktreeId, { tabId: tab.id, createdAt }, agent).then(
            (progress) => progress === 'ended' && onEnded()
          )
        }
      },
      intervalMs: LOOK_AGAIN_MS
    })
  }, [running, worktreeId, agent, onEnded])
  if (!command || !ran) {
    return null
  }
  return (
    <OnboardingInlineCommandTerminal
      command={command}
      runAtOnce={RUN_AT_ONCE}
      forceHostRuntime
      title={name}
      ariaLabel={name}
      terminalHeightPx={128}
      terminalTopMarginPx={0}
      autoScrollIntoView={false}
      worktreeId={worktreeId}
      onCommandFinished={onEnded}
      onTerminalExit={onEnded}
    />
  )
}
