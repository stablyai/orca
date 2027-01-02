import { useEffect, useRef, useState, type ReactNode } from 'react'
import { readBotChangeScope } from '#shared/bots/core/bot-change-scope'
import { botDeleteText, copiesLeftText } from '#shared/bots/deletion/bot-delete-copy'
import type { BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { BOT_DELETE_REPLY_TIMEOUT_MS } from '#shared/bots/deletion/bot-delete-reply-timeout'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '#shared/worktree/removal/removal'
import { failToast } from '../../components/feedback/fail-toast'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { formatList } from '../../i18n/list-format'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { subscribeRuntimeClientEvents } from '../../transport/runtime-client-event-subscription'
import { botFailureMessage } from '../core/bot-failure-message'
import { botDelete, readBotDeletePlan, type SheetBot } from '../core/bot-sheet-operations'
import { botSaveErrorMessage, useBotAgentLabels } from '../core/mobile-bot-sheet-copy'

/** What ends each bot's running delete's wait for the notice, also once its Settings are closed. */
const waiting = new Map<string, () => void>()

export type BotHome = {
  folderPath: string | null
  onDeleted: () => void
  /** For after `onDeleted`, as this page and its messages close with the bot. */
  tellOnList: (message: string) => void
}

/** Delete bot… in Settings: reads what a delete does now, asks, and asks again when that changed. */
export function useMobileBotDelete(props: {
  bot: SheetBot
  client: RpcClient | null
  hostName: string
  home: BotHome
  setSaving: (saving: boolean) => void
  showToast: (message: string, durationMs?: number) => void
  /** The page Settings shows; null is its list, the only place a question may open. */
  page: string | null
}): { ask: () => void; question: ReactNode } {
  const t = useMobileTranslation()
  const { bot, setSaving, page } = props
  const [deleting, setDeleting] = useState<{
    plan: BotDeletePlan | null
    again?: boolean
  } | null>(null)
  const shownPage = useRef(page)
  useEffect(() => {
    shownPage.current = page
  }, [page])

  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const agentLabel = useBotAgentLabels()
  const nameAgents = (agents: readonly string[]) =>
    formatList(t, agents.map(agentLabel), intlLocale, { type: 'conjunction' })
  /** The host names the agents that may keep some chats in its answer or, later, in a notice. Both go
   *  through `tell`, which ends the wait, so they are shown once. A notice waits for `deleted`: until this
   *  phone's own delete is done, it can be about another device's. */
  const waitForCopiesLeft = (client: RpcClient) => {
    let told = false
    let done = false
    let noticed: readonly string[] | undefined
    let unsubscribe: (() => void) | undefined
    const tell = (agents: readonly string[] = []) => {
      if (told) {
        return
      }
      told = true
      unsubscribe?.()
      if (waiting.get(bot.id) === tell) {
        waiting.delete(bot.id)
      }
      if (agents.length > 0) {
        props.home.tellOnList(copiesLeftText(t, bot.name, agents, nameAgents))
      }
    }
    waiting.get(bot.id)?.()
    waiting.set(bot.id, tell)
    unsubscribe = subscribeRuntimeClientEvents(client, {
      // After a reconnect the notice may have been missed.
      onReady: (replayed) => replayed && tell(),
      onLost: () => tell(),
      onEvent: (event) => {
        const { botIds, copiesLeft } =
          (event.type === 'botsChanged' && readBotChangeScope(event)) || {}
        if (copiesLeft && botIds?.includes(bot.id)) {
          noticed = copiesLeft
          void (done && tell(noticed))
        }
      }
    })
    // A stream that can't be opened may have said so before there was anything to unsubscribe.
    void (told && unsubscribe())
    const deleted = () => {
      done = true
      void (noticed && tell(noticed))
    }
    return { tell, deleted }
  }
  const deleteErrorMessage = (error: unknown) =>
    isHostNotConnectedError(error)
      ? botSaveErrorMessage(error, props.hostName)
      : error instanceof Error && error.message === UNSAVED_DRAFTS_REMOVAL_REFUSAL
        ? t(
            'bots.settings.deleteUnsavedDrafts',
            'Its folder has unsaved editor changes. Save or close them on {{host}}, then delete again.',
            { host: props.hostName }
          )
        : (botFailureMessage(error) ??
          t('bots.settings.deleteFailed', 'Something went wrong. Try again.'))

  const askToDelete = async (client: RpcClient) => {
    setSaving(true)
    try {
      const plan = await readBotDeletePlan(client, bot.id)
      // Another page opened meanwhile keeps the screen.
      if (shownPage.current === null) {
        setDeleting({ plan })
      }
    } catch (error) {
      failToast(props.showToast, deleteErrorMessage(error), 1800)
    } finally {
      setSaving(false)
    }
  }

  const deleteBot = async (client: RpcClient, plan: BotDeletePlan | null) => {
    setSaving(true)
    const wait = waitForCopiesLeft(client)
    try {
      const { deleted, changed, copiesLeft } = botDelete.interpret(
        await botDelete.request(
          client,
          { botId: bot.id, ...(plan ? { confirmed: plan } : {}) },
          { failWhenDisconnected: true, responseTimeoutMs: BOT_DELETE_REPLY_TIMEOUT_MS }
        )
      )
      // Without chats to delete no notice may follow.
      if (copiesLeft || !deleted || !plan?.chats.length) {
        wait.tell(copiesLeft)
      } else {
        wait.deleted()
      }
      if (changed) {
        setDeleting({ plan: changed, again: true })
        return
      }
      props.home.onDeleted()
    } catch (error) {
      wait.tell()
      triggerError()
      props.showToast(deleteErrorMessage(error), 1800)
    } finally {
      setSaving(false)
    }
  }

  return {
    ask: () => props.client && void askToDelete(props.client),
    question: (
      <ConfirmModal
        // Asked again while another page shows: the question waits for the list.
        visible={deleting !== null && page === null}
        title={t('bots.settings.deleteTitle', 'Delete {{name}}?', { name: bot.name })}
        message={
          deleting?.plan
            ? botDeleteText(t, bot.name, deleting.plan, nameAgents, deleting.again)
            : props.home.folderPath
              ? t(
                  'bots.settings.deleteDetail',
                  'Its folder stays at {{path}}, with its soul and memory.',
                  { path: props.home.folderPath }
                )
              : t(
                  'bots.settings.deleteDetailNoPath',
                  'Its folder stays on {{host}}, with its soul and memory.',
                  { host: props.hostName }
                )
        }
        confirmLabel={t('bots.settings.deleteConfirm', 'Delete bot')}
        destructive
        onCancel={() => setDeleting(null)}
        onConfirm={() => props.client && void deleteBot(props.client, deleting?.plan ?? null)}
      />
    )
  }
}
