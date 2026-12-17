import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { type Bot, isBotAgent } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAgentLaunchPicker, type BotAgentSetup } from './BotAgentLaunchPicker'
import { BotAvatar } from './BotAvatar'
import { useBotAgentMenu } from './use-bot-agent-choices'

type Chat = {
  id: string
  bot: string
  botRevision: string
  scope: string
  roomName?: string
  state: string
  current: { agent: string; model?: string; effort?: string }
}
export function BotSwitchDialog({
  bot,
  restoreFocus,
  close
}: {
  bot: Bot
  restoreFocus: () => void
  close: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const dismissed = useRef(false)
  function dismiss() {
    if (!dismissed.current) {
      dismissed.current = true
      close()
    }
  }
  const [rows, setRows] = useState<Chat[]>()

  const [selected, setPick] = useState<BotAgentSetup & { resetEffort?: boolean }>()
  const [saving, save] = useState(false)
  const [error, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const target = rows?.find((c) => c.scope === 'home')
  const menu = useBotAgentMenu(bot.hostId, true, bot.agent, true)
  const { id, hostId } = bot
  useEffect(() => {
    let active = true
    void callBotRpc<{ chats: Chat[] }>({ hostId }, 'bots.chatTargets', {})
      .then(({ chats }) => {
        if (!active) {
          return
        }
        const mine = chats.filter((c) => c.bot === id)
        setRows(mine)
      })
      .catch(() => {
        if (active) {
          fail(true)
        }
      })
    return () => {
      active = false
    }
  }, [id, hostId, attempt])
  const current = target?.current
  const setup: BotAgentSetup =
    current && isBotAgent(current.agent)
      ? {
          agent: current.agent,
          launch: {
            model: current.model,
            options: current.effort ? { effort: current.effort } : undefined
          }
        }
      : { agent: bot.agent }
  const busy = rows?.some((c) => c.state !== 'idle')
  const choices = menu.choices.filter(
    (agent) => agent !== bot.agent || rows?.some((c) => c.current.agent !== agent)
  )
  function refresh() {
    void menu.refreshInventory?.().catch(() => fail(true))
    fail(false)
    setRows(undefined)
    setPick(undefined)
    retry((n) => n + 1)
  }
  const pick = selected ?? setup
  const settled = menu.model.state === 'settled'
  const ready =
    settled &&
    target &&
    !busy &&
    choices.includes(pick.agent) &&
    !saving &&
    !error &&
    !menu.detectionFailed
  async function apply(): Promise<void> {
    if (!ready || !target) {
      return
    }
    save(true)
    try {
      const result = await callBotRpc<{ status: string; retainedOptions?: number }>(
        bot,
        'bots.chatTargets',
        {
          change: {
            sessionId: target.id,
            scope: 'bot',
            revision: target.botRevision,
            agent: pick.agent,
            model: pick.launch?.model,
            effort: pick.launch?.options?.effort,
            ...(selected?.resetEffort ? { resetEffort: true } : {})
          }
        }
      )
      if (result.status === 'committed-pending') {
        toast.info(t('bots.row.switchPending', 'Provider saved. Chat status is still updating.'))
        dismiss()
        return
      }
      if (result.status === 'recovery-required') {
        toast.error(
          t(
            'bots.row.switchRecovery',
            'Restart Orca to recover the saved provider before trying again.'
          )
        )
        dismiss()
        return
      }
      if (result.status !== 'applied') {
        fail(true)
        save(false)
        return
      }
      toast.success([bot.name, pick.agent, t('settings.bots.saved', 'Saved')].join(' · '), {
        description: result.retainedOptions
          ? t(
              'bots.row.switchRetained',
              'Chats already on this provider kept their model and effort.'
            )
          : undefined
      })
      dismiss()
    } catch {
      fail(true)
    }
    save(false)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          dismiss()
        }
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          restoreFocus()
        }}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <BotAvatar bot={bot} className="size-7 rounded-md" />
              {bot.name}
            </span>
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.row.switchInfo',
              'Update the bot, its open chats, groups and automations. The new provider may receive chat history on the next message.'
            )}
          </DialogDescription>
        </DialogHeader>
        {error || menu.detectionFailed ? (
          <>
            <p className="text-sm text-destructive">
              {menu.detectionFailed
                ? t(
                    'components.agentSessionContinuation.detectionFailed',
                    'Could not detect Agents on this workspace host.'
                  )
                : t(
                    'bots.row.switchFailed',
                    'Could not confirm the switch. Check the chats and try again.'
                  )}
            </p>
            <Button variant="outline" onClick={refresh}>
              {t('bots.chats.searchRetry', 'Try again')}
            </Button>
          </>
        ) : !rows ? (
          '…'
        ) : !target ? (
          t('bots.row.switchEmpty', 'No open chats')
        ) : !settled ? (
          '…'
        ) : !choices.length ? (
          t('bots.row.switchNone', 'No other eligible providers.')
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {t('bots.chats.title', 'Chats')} · {rows.length}
            </p>
            <BotAgentLaunchPicker
              key={target.id}
              model={menu.model}
              choices={choices}
              value={pick}
              modelAndEffortOnly
              worktreeId={folderWorkspaceKey(bot.folderWorkspaceId)}
              withPermission={false}
              variant="switcher"
              disabled={saving || busy}
              onChange={(next, _permission, resetEffort) => {
                const cleared =
                  !next.launch?.options?.effort &&
                  (resetEffort || (next.agent === pick.agent && selected?.resetEffort))
                setPick(cleared ? { ...next, resetEffort: true } : next)
              }}
            />
            {busy && (
              <p className="text-xs text-muted-foreground">
                {t('bots.row.switchBusy', 'Wait for all chats to finish.')}
              </p>
            )}
          </>
        )}
        {saving && (
          <p role="status">
            {t('bots.row.switchSaving', 'Saving… Closing this window will not cancel the switch.')}
          </p>
        )}
        <DialogFooter>
          {busy && !error && (
            <Button variant="outline" disabled={saving} onClick={refresh}>
              {t('bots.row.switchRefresh', 'Refresh')}
            </Button>
          )}
          <Button variant="outline" onClick={dismiss}>
            {saving ? t('common.close', 'Close') : t('common.cancel', 'Cancel')}
          </Button>
          <Button disabled={!ready} onClick={() => void apply()}>
            {t('bots.access.fixAskAction', 'Switch')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
