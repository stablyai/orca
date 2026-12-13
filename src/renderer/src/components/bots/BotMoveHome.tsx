import { useRef, useState } from 'react'
import { FolderInput } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc, botTarget } from '@/lib/bot-hosts'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { refreshBotHost } from '@/lib/bot-catalog'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY,
  type AgentSessionWorkspaceSleepResult
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-workspace-sleep'
import type { Bot } from '../../../../shared/bot-types'
import { botErrorText } from './bot-presentation'

import { BotMoveHomeDialog, type BotHomeMoveView } from './BotMoveHomeDialog'
type Move = BotHomeMoveView
type Result = { bot: Bot; move: Move | null }

export function BotMoveHome({ bot, disabled }: { bot: Bot; disabled?: boolean }) {
  const t = useTranslate()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [folder, setFolder] = useState(bot.folder)
  const [move, setMove] = useState<Move | null>(null)
  const [busy, setBusy] = useState(false)
  const [sleepStatus, setSleepStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const request = (params: { folder?: string; rollback?: boolean } = {}) =>
    callBotRpc<Result>(bot, 'bots.moveHome', { botId: bot.id, ...params })
  const show = async () => {
    setOpen(true)
    setBusy(true)
    setError(null)
    setSleepStatus(null)
    setFolder(bot.folder)
    try {
      setMove((await request()).move)
    } catch (cause) {
      setError(botErrorText(cause))
    }
    setBusy(false)
  }
  const sleepChats = async () => {
    if (busy || disabled || !bot.paused || bot.shares?.some((share) => share.kind === 'account')) {
      return
    }
    setBusy(true)
    setError(null)
    setSleepStatus(null)
    try {
      const target = botTarget(bot)
      const marksSleep =
        target.kind !== 'environment' ||
        (await runtimeEnvironmentSupportsCapability(
          target.environmentId,
          AGENT_SESSION_WORKSPACE_SLEEP_MARK_RUNTIME_CAPABILITY
        ))
      const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
      const result = await callBotRpc<AgentSessionWorkspaceSleepResult>(
        bot,
        'agentSession.sleepWorkspace',
        { workspaceId, ...(marksSleep ? { markAsleep: true } : {}) },
        { timeoutMs: 120_000 }
      )
      if (result.failures?.length) {
        const remaining = result.failures
          .map((failure) => failure.sessionId ?? t('bots.moveHome.inventory', 'Chat inventory'))
          .join(', ')
        setError(
          t(
            'bots.moveHome.sleepFailed',
            'Could not confirm these chats stopped: {{remaining}}. Retry sleep before moving.',
            { remaining }
          )
        )
      } else {
        setSleepStatus(
          t(
            'bots.moveHome.slept',
            'Chats stopped: {{total}}. Orca will check again when you move the folder.',
            { total: result.stoppedSessionIds.length }
          )
        )
      }
    } catch (cause) {
      setError(botErrorText(cause))
    }
    setBusy(false)
  }
  const submit = async (rollback = false) => {
    if (busy) {
      return
    }
    setBusy(true)
    setError(null)
    setSleepStatus(null)
    try {
      await request(rollback ? { rollback: true } : { folder: move?.to ?? folder })
      await refreshBotHost(bot.hostId)
      setOpen(false)
    } catch (cause) {
      setError(botErrorText(cause))
      try {
        setMove((await request()).move)
      } catch {
        /* Keep the original refusal visible. */
      }
    }
    setBusy(false)
  }
  return (
    <>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={() => void show()}
      >
        <FolderInput />
        {t('bots.moveHome.open', 'Move bot home…')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) {
            setOpen(value)
          }
        }}
      >
        <BotMoveHomeDialog
          bot={bot}
          folder={folder}
          move={move}
          busy={busy}
          error={error}
          sleepStatus={sleepStatus}
          onSleepChats={() => void sleepChats()}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            triggerRef.current?.focus()
          }}
          onFolderChange={(value) => {
            setFolder(value)
            setError(null)
            setSleepStatus(null)
          }}
          onCancel={() => setOpen(false)}
          onSubmit={(rollback) => void submit(rollback)}
        />
      </Dialog>
    </>
  )
}
