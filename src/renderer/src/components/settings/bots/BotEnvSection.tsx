// Settings › Bots › this bot › Environment variables: values only this bot's chats start with.
import React, { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { useBotHostHas } from '@/lib/bot-host-status'
import { SettingsInsetRow } from '@/components/bots/settings-view/BotSettingsRows'
import { useBotSettingsLeaveGuard } from '@/components/bots/settings-view/bot-settings-leave-guard'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import type { BotSettingsPage } from '@/components/bots/settings-view/bot-settings-place'
import { BOTS_ENV_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { BotToolSecretRows } from '@/components/bots/BotToolSecretRows'
import { botToolErrorMessage } from '@/components/bots/bot-tools-client'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { Bot } from '../../../../../shared/bot-types'
import { hasSavedValue, type SecretDraft } from '../../../../../shared/bots/bot-tool-draft'
import {
  BotEnvRowsSchema,
  type BotEnvName,
  type BotEnvRow
} from '../../../../../shared/bots/bot-env'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'

const draftsOf = (env: readonly BotEnvName[]): SecretDraft[] =>
  env.map(({ key }) => ({ id: createBrowserUuid(), key, value: '', savedKey: key }))

/** A blank new row is dropped; a blank row whose name has a saved value keeps it, even after a rename
 *  back to that name. */
function rowsToSave(drafts: readonly SecretDraft[], saved: readonly BotEnvName[]): BotEnvRow[] {
  const savedNames = new Set(saved.map(({ key }) => key))
  return drafts
    .filter((row) => row.key.trim() !== '' || row.value !== '')
    .map((row) =>
      row.value === '' && (hasSavedValue(row) || savedNames.has(row.key.trim()))
        ? { key: row.key.trim(), keep: true }
        : { key: row.key.trim(), value: row.value }
    )
}

/** The row that opens this page; present only from a host that keeps a bot's own variables. */
export function BotEnvSettingsRow({
  bot,
  open
}: {
  bot: Bot
  open: (page: BotSettingsPage) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!useBotHostHas(bot.hostId, BOTS_ENV_RUNTIME_CAPABILITY)) {
    return null
  }
  return (
    <SettingsInsetRow
      icon={<KeyRound />}
      title={t('settings.bots.env.title', 'Environment variables')}
      page="environment"
      onOpen={() => open('environment')}
    />
  )
}

export function BotEnvSection({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const [saved, setSaved] = useState<BotEnvName[] | null>(null)
  const [drafts, setDrafts] = useState<SecretDraft[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { id: botId, hostId } = bot
  // A failed read may be transient, so Clear is offered only once a retry of this bot's read fails too.
  const [retry, setRetry] = useState({ of: botId, count: 0 })
  const retries = retry.of === botId ? retry.count : 0

  // Keyed on the bot's identity: a relisted bot is a new object, and reloading would drop drafts.
  useEffect(() => {
    let live = true
    void callBotRpc<{ env: BotEnvName[] }>({ hostId }, 'bots.env.list', { botId }).then(
      ({ env }) => {
        if (live) {
          setSaved(env)
          setDrafts(draftsOf(env))
        }
      },
      (error: unknown) => live && setLoadError(botToolErrorMessage(error))
    )
    return () => {
      live = false
    }
  }, [botId, hostId, retries])

  const reload = (): void => {
    setLoadError(null)
    setRetry({ of: botId, count: retries + 1 })
  }

  const rows = rowsToSave(drafts, saved ?? [])
  const parsed = BotEnvRowsSchema.safeParse(rows)
  const problem = parsed.success ? null : (parsed.error.issues[0]?.message ?? null)
  const dirty =
    saved !== null &&
    (drafts.length !== saved.length ||
      drafts.some(
        (row, index) => !hasSavedValue(row) || row.value !== '' || row.key !== saved[index]?.key
      ))

  const confirm = useConfirmationDialog()
  useBotSettingsLeaveGuard(
    dirty
      ? () =>
          confirm({
            title: t('settings.bots.env.leaveTitle', 'Discard unsaved variables?'),
            description: t(
              'settings.bots.env.leaveDescription',
              'Your changes to these variables aren’t saved. Leaving discards them.'
            ),
            confirmLabel: t('settings.bots.env.discard', 'Discard'),
            confirmVariant: 'destructive'
          })
      : null
  )

  const save = (env: BotEnvRow[] = rows): void => {
    setSaving(true)
    void callBotRpc<{ env: BotEnvName[] }>(bot, 'bots.env.save', { botId: bot.id, env })
      .then(({ env }) => {
        setLoadError(null)
        setSaved(env)
        setDrafts(draftsOf(env))
        toast.success(
          t('settings.bots.env.saved', 'Saved. {{name}}’s next chat starts with these.', {
            name: bot.name
          })
        )
      })
      .catch((error: unknown) => toast.error(botToolErrorMessage(error)))
      .finally(() => setSaving(false))
  }

  // Values that still don't open after a retry can't be kept, only replaced; an empty save replaces them without reading.
  const clear = (): void => {
    void confirm({
      title: t('settings.bots.env.clearTitle', 'Clear this bot’s variables?'),
      description: t(
        'settings.bots.env.clearDescription',
        'Orca still can’t open the saved values on this computer. Clearing deletes them for good so you can enter them again.'
      ),
      confirmLabel: t('settings.bots.env.clear', 'Clear variables'),
      confirmVariant: 'destructive'
    }).then((confirmed) => confirmed && save([]))
  }

  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={t('settings.bots.env.title', 'Environment variables')}
        description={t(
          'settings.bots.env.description',
          'Only this bot’s chats start with these, over the variables every agent gets. Values are locked on the bot’s computer, never shown again, and a bot can’t change them.'
        )}
      />
      <div className="space-y-3 rounded-xl border border-border bg-card px-4 py-3 shadow-xs">
        {loadError ? (
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">{loadError}</p>
            <div className="flex shrink-0 gap-2">
              {retries > 0 ? (
                <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={clear}>
                  {t('settings.bots.env.clear', 'Clear variables')}
                </Button>
              ) : null}
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={reload}>
                {t('settings.bots.env.retry', 'Try again')}
              </Button>
            </div>
          </div>
        ) : saved === null ? null : (
          <>
            {/* Locked while saving, so the reset to the saved set can't drop a later edit. */}
            <fieldset disabled={saving} className="m-0 min-w-0 border-0 p-0">
              <BotToolSecretRows kind="variable" rows={drafts} onChange={setDrafts} locked dense />
            </fieldset>
            {problem && dirty ? <p className="text-xs text-destructive">{problem}</p> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!dirty || saving}
                onClick={() => setDrafts(draftsOf(saved))}
              >
                {t('settings.bots.env.discard', 'Discard')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!dirty || saving || problem !== null}
                onClick={() => save()}
              >
                {t('settings.bots.env.save', 'Save')}
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
