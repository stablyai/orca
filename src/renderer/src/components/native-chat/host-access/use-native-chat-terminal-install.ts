import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import type { ManagedRuntimeInstallLayout } from '@/components/managed-runtime/managed-runtime-install-card'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { onTerminalCommandFinished } from '@/lib/terminal/output/terminal-command-finished-event'
import { useHostStructuredAgentAvailability } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent-availability'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { agentSessionInstallCommand } from '#shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isAgentSessionHandleProvider } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { relayedWslHostPlatform } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  agentInstallKey,
  checkAgentProgram,
  lookAgainForAgent,
  readAgentTerminalInstall,
  setAgentTerminalInstall,
  startAgentTerminalInstall,
  subscribeAgentTerminalInstalls,
  targetAvailabilityOwner,
  type AgentInstallSubject
} from './agent-terminal-install'
import {
  readHostCommandTab,
  useNativeChatHostCommandTerminal
} from './native-chat-host-command-terminal'
import {
  nativeChatTerminalInstallCard,
  type NativeChatInstallCard
} from './native-chat-terminal-install-card'

const INSTALL_LOOK_INTERVAL_MS = 3_000

export type NativeChatTerminalInstall = {
  card: NativeChatInstallCard
  pending: boolean
  onAct: () => void
}

/** Setup for an agent the chat's computer says is missing and Orca can't download; null otherwise, an unknown answer included. */
export function useNativeChatTerminalInstall(input: {
  target: RuntimeClientTarget
  agent: string
  agentLabel: string
  worktreeId: string | null
  groupId?: string
  isVisible: boolean
  /** The chat's program runs, or Orca's own install covers this agent. */
  covered: boolean
  /** This chat's own start found no program, which the host's last answer may not know yet. */
  startFoundNone: boolean
  layout: ManagedRuntimeInstallLayout
}): NativeChatTerminalInstall | null {
  const t = useTranslate()
  const { target, agent, worktreeId, isVisible } = input
  // Claude and Codex keep their own words where Orca can't install them.
  const applies =
    !input.covered &&
    worktreeId !== null &&
    isTuiAgent(agent) &&
    !isAgentSessionHandleProvider(agent)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const remote = useRuntimeHostStatusViewSelector(environmentId, (entry) =>
    lastVerifiedRuntimeStatus(entry)
  )
  const contact = useRuntimeHostStatusViewSelector(
    environmentId,
    (entry) => `${entry?.connectionGeneration ?? 0}:${entry?.hostContactEpoch ?? 0}`
  )
  const owner = applies ? targetAvailabilityOwner(target, remote) : null
  const availability = useHostStructuredAgentAvailability(
    owner && { ...owner, contact, hold: isVisible }
  )
  const published = availability?.state === 'received' ? availability.byAgent.get(agent) : undefined
  const missing = applies && published?.chatProgram === 'missing' && published.state !== 'refused'
  const key = agentInstallKey(target, agent)
  const read = useCallback(() => readAgentTerminalInstall(key), [key])
  const running = useAppViewExternalStore(subscribeAgentTerminalInstalls, read, read)
  const phase = running?.phase ?? null
  const tabId = running?.phase === 'running' ? running.tab?.tabId : undefined
  const tabOpen = useAppStoreKey('tabsByWorktree', (tabs) =>
    Boolean(tabId && worktreeId && tabs[worktreeId]?.some((tab) => tab.id === tabId))
  )
  const terminal = useNativeChatHostCommandTerminal(input)
  const [rechecking, setRechecking] = useState(false)
  const subject = useMemo(
    (): AgentInstallSubject | null => (worktreeId ? { target, agent, worktreeId } : null),
    [target, agent, worktreeId]
  )

  // An install that brought the agent, wherever it ran, leaves nothing to say.
  const found = published?.chatProgram === 'available' || published?.chatProgram === 'installable'
  useEffect(() => {
    if (found) {
      setAgentTerminalInstall(key, undefined)
    }
  }, [found, key])

  const lookAgain = useEffectEvent(() => {
    if ((missing || (applies && input.startFoundNone)) && subject) {
      void lookAgainForAgent(subject)
    }
  })
  // A shell that doesn't report finished commands is asked while its install is on screen.
  useEffect(() => {
    if (phase !== 'running' || !isVisible) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => lookAgain(),
      intervalMs: INSTALL_LOOK_INTERVAL_MS
    })
  }, [phase, isVisible])
  // The answer held from before the chat was left may be out of date, and closing the terminal ends an install.
  useEffect(() => {
    if (isVisible) {
      lookAgain()
    }
  }, [isVisible, key, tabOpen, input.startFoundNone])
  useEffect(() => {
    if (!missing || !isVisible) {
      return
    }
    const stopCommands = onTerminalCommandFinished((detail) => {
      if (detail.worktreeId === worktreeId) {
        lookAgain()
      }
    })
    const focused = (): void => lookAgain()
    window.addEventListener('focus', focused)
    return () => {
      window.removeEventListener('focus', focused)
      stopCommands()
    }
  }, [missing, isVisible, worktreeId])

  if (!missing || !subject || !terminal) {
    return null
  }
  const command = agentSessionInstallCommand(
    agent,
    environmentId
      ? (remote?.hostPlatform ?? relayedWslHostPlatform(environmentId))
      : getRendererAppPlatform()
  )
  const install = (line: string): void => {
    void terminal.open(line).then((opened) => {
      if (opened) {
        startAgentTerminalInstall(subject, readHostCommandTab(target, subject.worktreeId, line))
      }
    })
  }
  const recheck = (): void => {
    setRechecking(true)
    void checkAgentProgram(subject, true)
      .then((program) => {
        if (program === undefined) {
          toast.error(
            t(
              'components.native-chat.install.cliRecheckFailed',
              'Could not check installed agents on this host. Try again.'
            )
          )
        } else {
          setAgentTerminalInstall(key, undefined)
        }
      })
      .finally(() => setRechecking(false))
  }
  const card = nativeChatTerminalInstallCard(
    {
      agent: input.agentLabel,
      layout: input.layout,
      phase,
      installable: command !== null,
      paired: environmentId !== null
    },
    t
  )
  return {
    card,
    pending: terminal.opening || rechecking,
    onAct: () => {
      const homepage = getAgentCatalog().find((entry) => entry.id === agent)?.homepageUrl
      if (command) {
        install(command)
      } else if (card.action?.kind === 'recheck') {
        recheck()
      } else if (homepage) {
        openAppHttpLink(homepage, { worktreeId })
        setAgentTerminalInstall(key, { phase: 'siteOpened' })
      }
    }
  }
}
