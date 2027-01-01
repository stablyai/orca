import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert } from 'react-native'
import { botDeleteText, copiesLeftText } from '#shared/bots/deletion/bot-delete-copy'
import {
  BOT_DELETE_REPLY_TIMEOUT_MS,
  type BotDeletePlan
} from '#shared/bots/deletion/bot-delete-plan'
import { UNSAVED_DRAFTS_REMOVAL_REFUSAL } from '#shared/worktree/removal/removal'
import { failToast } from '../../components/feedback/fail-toast'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { formatList } from '../../i18n/list-format'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { triggerError } from '../../platform/haptics/haptics'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botFailureMessage } from '../core/bot-failure-message'
import { botDelete, readBotDeletePlan, type SheetBot } from '../core/bot-sheet-operations'
import { botAgentLabel, botSaveErrorMessage } from '../core/mobile-bot-sheet-copy'

/** The bot each Settings in front is for. */
const settingsInFront = new Map<object, string>()

/** Whether this bot's Settings are in front, asked once a delete that can take minutes is done. */
function useSettingsInFront(key: string, shown: boolean): () => boolean {
  useEffect(() => {
    if (!shown) {
      return
    }
    const settings = {}
    settingsInFront.set(settings, key)
    return () => void settingsInFront.delete(settings)
  }, [key, shown])
  return () => [...settingsInFront.values()].includes(key)
}

/** Delete bot… in Settings: reads what a delete does now, asks, and asks again when that changed. */
export function useMobileBotDelete(props: {
  bot: SheetBot
  client: RpcClient | null
  hostName: string
  hostKey: string
  /** In front, no other screen over it. */
  shown: boolean
  home: { folderPath: string | null; onDeleted: () => void }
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
  const inFront = useSettingsInFront(`${props.hostKey}\n${bot.id}`, props.shown)
  const shownPage = useRef(page)
  useEffect(() => {
    shownPage.current = page
  }, [page])

  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const nameAgents = (agents: readonly string[]) =>
    formatList(t, agents.map(botAgentLabel), intlLocale, { type: 'conjunction' })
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
    try {
      const { changed, copiesLeft } = botDelete.interpret(
        await botDelete.request(
          client,
          { botId: bot.id, ...(plan ? { confirmed: plan } : {}) },
          { failWhenDisconnected: true, responseTimeoutMs: BOT_DELETE_REPLY_TIMEOUT_MS }
        )
      )
      if (copiesLeft?.length) {
        // The page and its messages close with the bot.
        Alert.alert(bot.name, copiesLeftText(t, copiesLeft, nameAgents))
      }
      if (changed) {
        setDeleting({ plan: changed, again: true })
        return
      }
      if (inFront()) {
        props.home.onDeleted()
      }
    } catch (error) {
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
