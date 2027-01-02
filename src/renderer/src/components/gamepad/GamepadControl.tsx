import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { subscribeAgentAttention } from '@/attention/agent-attention-notification-delivery'
import { useTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { useVisibleTerminalQuickCommandHosts } from '@/lib/terminal/quick-commands/use-visible-terminal-quick-command-hosts'
import { runQuickCommandInNewTab } from '@/lib/terminal/quick-commands/run-quick-command-in-new-tab'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  getTerminalQuickCommandBody,
  isTerminalAgentQuickCommand
} from '#shared/terminal/quick-commands/terminal-quick-commands'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { onScreenPaneKey, openNextAgentCall, workspaceName } from './gamepad-agent-calls'
import {
  runsAgent,
  terminalTitle,
  typeIntoTerminal,
  type GamepadTerminal
} from './gamepad-terminal-input'
import type { GamepadOverlay } from './gamepad-overlay'
import { WHEEL_CAPACITY } from './gamepad-wheel-sectors'
import { vibrateGamepad } from './standard-gamepad'
import { useGamepadLoop } from './use-gamepad-loop'
import { GamepadWheel } from './GamepadWheel'
import { GamepadEmptyWheel, GamepadHoldHint, GamepadNotice, type Notice } from './GamepadOverPane'

const CALL_NOTICE_MS = 6000
const PLACE_NOTICE_MS = 1200

type SendResult = Awaited<ReturnType<typeof typeIntoTerminal>>

async function runCommand(
  command: TerminalQuickCommand,
  terminal: GamepadTerminal
): Promise<SendResult> {
  const isAgentPrompt = isTerminalAgentQuickCommand(command)
  if (isAgentPrompt && !runsAgent(terminal)) {
    return runQuickCommandInNewTab({ command, worktreeId: terminal.worktreeId })
      ? 'typed'
      : 'failed'
  }
  return typeIntoTerminal(
    terminal,
    getTerminalQuickCommandBody(command),
    isAgentPrompt || command.appendEnter
  ).catch(() => 'failed' as const)
}

/** Every vibration comes with words on screen that say why; it also names where a switch has led. */
function useGamepadNotice() {
  const t = useTranslate()
  const [notice, setNotice] = useState<Notice | null>(null)
  const hideTimer = useRef<number | undefined>(undefined)
  const showNotice = (next: Notice, duration: number): void => {
    setNotice(next)
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => setNotice(null), duration)
  }
  const nameArrivalUntil = useRef(0)
  const onWorkspaceChange = useEffectEvent(() => {
    const { activeWorktreeId } = useAppStore.getState()
    if (activeWorktreeId && performance.now() < nameArrivalUntil.current) {
      showNotice({ subject: workspaceName(activeWorktreeId) }, PLACE_NOTICE_MS)
    }
  })
  const onAgentAttention = useEffectEvent(
    (
      {
        source,
        agentState,
        paneKey,
        worktreeId
      }: Parameters<Parameters<typeof subscribeAgentAttention>[0]>[0],
      hasBanner: boolean
    ) => {
      // With Orca behind another window, only the desktop banner can say why.
      if (source !== 'agent-task-complete' || !worktreeId || !(document.hasFocus() || hasBanner)) {
        return
      }
      const asks = agentState === 'blocked' || agentState === 'waiting'
      const onScreen = document.hasFocus() && paneKey !== undefined && paneKey === onScreenPaneKey()
      if (onScreen && !asks) {
        return
      }
      vibrateGamepad(asks ? 'agentAsks' : 'agentDone')
      showNotice(
        {
          tone: asks ? 'asks' : 'done',
          subject: workspaceName(worktreeId),
          text: asks
            ? t('gamepad.call.needsAnswer', 'needs an answer')
            : t('gamepad.call.finished', 'finished'),
          opens: !onScreen
        },
        CALL_NOTICE_MS
      )
    }
  )
  useEffect(() => {
    const stops = [
      subscribeAgentAttention((request, { delivered }) => onAgentAttention(request, delivered)),
      subscribeAppStoreKeys(['activeWorktreeId'], () => onWorkspaceChange())
    ]
    return () => {
      for (const stop of stops) {
        stop()
      }
      window.clearTimeout(hideTimer.current)
    }
  }, [])
  return {
    notice,
    openCall: () => {
      nameArrivalUntil.current = performance.now() + PLACE_NOTICE_MS
      if (openNextAgentCall()) {
        setNotice(null)
      } else {
        showNotice({ text: t('gamepad.call.none', 'No agent is calling') }, PLACE_NOTICE_MS)
      }
    },
    sendCommand: async (command: TerminalQuickCommand, terminal: GamepadTerminal) => {
      const result = await runCommand(command, terminal)
      if (result === 'typed') {
        vibrateGamepad('sent')
        showNotice(
          { subject: command.label, text: t('gamepad.send.done', 'sent') },
          PLACE_NOTICE_MS
        )
        return
      }
      vibrateGamepad('refused')
      toast.error(
        result === 'agent-asks'
          ? t(
              'gamepad.send.agentAsks',
              'The agent may be waiting for an answer. Answer it with the D-pad and A, then send again.'
            )
          : t('gamepad.send.failed', 'This terminal did not take the text.')
      )
    },
    nameNextWorkspace: () => {
      nameArrivalUntil.current = performance.now() + PLACE_NOTICE_MS
    }
  }
}

export default function GamepadControl({
  onStepWorkspace
}: {
  onStepWorkspace: (direction: 'up' | 'down', isRepeat: boolean) => void
}): React.JSX.Element | null {
  const { notice, openCall, sendCommand, nameNextWorkspace } = useGamepadNotice()
  const worktreeId = useAppStoreKey('activeWorktreeId') ?? ''
  const candidate = getRepoIdFromWorktreeId(worktreeId)
  const repoId = useAppStoreKey('repos', (repos) =>
    candidate ? (getIndexedReposById(repos, candidate)[0]?.id ?? null) : null
  )
  const { hosts, executionHostId, refreshRemoteHost } = useTerminalQuickCommandHosts(worktreeId)
  const visibleHosts = useVisibleTerminalQuickCommandHosts(hosts, executionHostId, repoId)
  useEffect(() => {
    refreshRemoteHost()
  }, [refreshRemoteHost])
  const commands = useMemo(
    () =>
      visibleHosts
        .flatMap((host) => [...host.repoCommands, ...host.globalCommands])
        .slice(0, WHEEL_CAPACITY),
    [visibleHosts]
  )
  const overlay = useGamepadLoop({
    slotCount: commands.length,
    onStepWorkspace: (direction, isRepeat) => {
      nameNextWorkspace()
      onStepWorkspace(direction, isRepeat)
    },
    onOpenCall: openCall,
    onAddCommand: () => {
      appStoreActions.openSettingsTarget({
        pane: 'quick-commands',
        repoId: null,
        intent: 'add-quick-command'
      })
      appStoreActions.openSettingsPage()
    },
    onSend: (slot, terminal) => {
      const command = commands[slot]
      if (command) {
        void sendCommand(command, terminal)
      }
    }
  })
  return (
    <>
      {overlay ? <OverlayView overlay={overlay} commands={commands} /> : null}
      {notice ? <GamepadNotice {...notice} /> : null}
    </>
  )
}

function OverlayView({
  overlay,
  commands
}: {
  overlay: GamepadOverlay
  commands: readonly TerminalQuickCommand[]
}): React.JSX.Element | null {
  if (overlay.kind === 'hold-escape') {
    return <GamepadHoldHint box={overlay.box} />
  }
  if (commands.length === 0) {
    return overlay.kind === 'choosing' ? <GamepadEmptyWheel box={overlay.box} /> : null
  }
  return (
    <GamepadWheel
      commands={commands}
      slot={overlay.slot}
      phase={overlay.kind}
      target={terminalTitle(overlay.terminal)}
      box={overlay.box}
    />
  )
}
