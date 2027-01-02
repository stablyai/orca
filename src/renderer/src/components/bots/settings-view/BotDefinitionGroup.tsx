// A bot's portable definition: save its role, own skills, selected memories and project links into a
// user-chosen backup directory, or restore a new bot from a backup file.
import { useState } from 'react'
import { Download, FileUp, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Bot } from '#shared/bot-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { callBotRpc } from '@/lib/bot-hosts'
import { botErrorMessage } from '../core/bot-presentation'
import { SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

export function BotDefinitionGroup({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState<'export' | 'restore' | null>(null)

  const backup = async (): Promise<void> => {
    const directory = await window.api.shell.pickDirectory({})
    if (!directory) {
      return
    }
    setBusy('export')
    try {
      const result = await callBotRpc(bot, 'bots.definition.export', {
        botId: bot.id,
        directory
      })
      toast.success(t('bots.definition.exported', 'Saved to {{path}}', { path: result.filePath }), {
        description: t(
          'bots.definition.exportedDetail',
          '{{skills}} skills, {{memory}} memories, {{projects}} linked projects.',
          {
            skills: result.skills.length,
            memory: result.memory.length,
            projects: result.projectCount
          }
        )
      })
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  const restore = async (): Promise<void> => {
    const filePath = await window.api.shell.pickAttachment()
    if (!filePath) {
      return
    }
    setBusy('restore')
    try {
      const result = await callBotRpc(bot, 'bots.definition.restore', { filePath })
      const unresolved = result.projects
        .filter((project) => project.status === 'unresolved')
        .map((project) => project.displayName)
      toast.success(t('bots.definition.restored', 'Restored {{name}}', { name: result.bot.name }), {
        description:
          unresolved.length > 0
            ? t('bots.definition.unresolved', 'Relink unresolved projects: {{names}}.', {
                names: unresolved.join(', ')
              })
            : t(
                'bots.definition.restoredDetail',
                '{{skills}} skills and {{memory}} memories restored.',
                {
                  skills: result.restored.skills.length,
                  memory: result.restored.memory.length
                }
              )
      })
    } catch (error) {
      toast.error(botErrorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  return (
    <SettingsInsetGroup title={t('bots.definition.title', 'Portable definition')}>
      <SettingsInsetRow
        icon={<Download />}
        title={t('bots.definition.backup', 'Back up to folder')}
        detail={t(
          'bots.definition.backupDetail',
          'Saves SOUL.md, own skills, selected memory files and linked Folder Projects. Never sessions, browser profiles or Orca credentials.'
        )}
        wrapDetail
        wrapEnd="button"
        end={
          <Button
            variant="outline"
            size="xs"
            disabled={busy !== null}
            onClick={() => void backup()}
          >
            {busy === 'export' ? <Loader2 className="size-3 animate-spin" /> : null}
            {t('bots.definition.chooseFolder', 'Choose folder…')}
          </Button>
        }
      />
      <SettingsInsetRow
        icon={<FileUp />}
        title={t('bots.definition.restore', 'Restore from backup')}
        detail={t(
          'bots.definition.restoreDetail',
          'Creates a new bot from a backup file. Projects not registered on this computer wait for relinking.'
        )}
        wrapDetail
        wrapEnd="button"
        end={
          <Button
            variant="outline"
            size="xs"
            disabled={busy !== null}
            onClick={() => void restore()}
          >
            {busy === 'restore' ? <Loader2 className="size-3 animate-spin" /> : null}
            {t('bots.definition.chooseFile', 'Choose file…')}
          </Button>
        }
      />
    </SettingsInsetGroup>
  )
}
