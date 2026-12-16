// @protected-copy: Granting access to a bot by WeCom user ID
import { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import type { Bot, BotWeComLink } from '../../../../../shared/bot-types'
import { BotConnectorSection } from '../bot-connector-people'

export function WeComMembers({ bot, link }: { bot: Bot; link: BotWeComLink }): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [user, setUser] = useState('')
  const [alias, setAlias] = useState('')
  const [busy, setBusy] = useState(false)
  const members = bot.members.filter(
    (m) => m.source === 'wecom' && m.workspaceId === link.wecomBotId
  )
  const id = user.trim()
  const editing = members.some((m) => m.id === id)
  const write = async (memberId: string, remove: boolean): Promise<void> => {
    const key = { id: memberId, source: 'wecom', workspaceId: link.wecomBotId }
    setBusy(true)
    try {
      if (
        !remove &&
        !(await confirm({
          title: t('bots.wecom.members.confirm', 'Allow this WeCom user to ask the bot?'),
          description: t(
            'bots.wecom.members.warning',
            'Check the ID carefully. {{id}} can use this bot’s tools and access its shared resources.',
            { id: memberId }
          ),
          confirmLabel: t('bots.wecom.members.allow', 'Allow access')
        }))
      ) {
        setBusy(false)
        return
      }
      await updateBot(bot, {
        ...(remove || editing ? { removeMember: key } : {}),
        ...(!remove ? { addMembers: [{ ...key, name: alias.trim() || memberId }] } : {})
      })
      setUser('')
      setAlias('')
    } catch {
      toast.error(t('bots.wecom.members.failed', 'Could not save WeCom access.'))
    }
    setBusy(false)
  }
  const memberLabel = t('bots.wecom.members.user', 'WeCom user ID')
  const aliasLabel = t('bots.wecom.members.alias', 'Display name (optional)')
  return (
    <BotConnectorSection title={t('bots.wecom.members.title', 'Who can ask')}>
      <div className="space-y-2">
        {members.map((member) => (
          <div key={member.id} className="flex items-center gap-2 text-sm">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              className="min-w-0 flex-1 justify-start"
              onClick={() => {
                setUser(member.id)
                setAlias(member.name === member.id ? '' : member.name)
              }}
            >
              <span className="truncate">
                {member.name === member.id ? member.id : `${member.name} · ${member.id}`}
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void write(member.id, true)}
            >
              {t('bots.wecom.members.remove', 'Remove')}
            </Button>
          </div>
        ))}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void write(id, false)
          }}
        >
          <Input
            className="min-w-32 flex-1"
            required
            maxLength={128}
            value={user}
            onChange={(e) => setUser(e.target.value)}
            aria-label={memberLabel}
            placeholder={memberLabel}
            disabled={busy}
          />
          <Input
            className="min-w-32 flex-1"
            maxLength={80}
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
            aria-label={aliasLabel}
            placeholder={aliasLabel}
            disabled={busy}
          />
          <Button type="submit" size="sm" disabled={!id || busy || id === link.ownerWecomUserId}>
            {editing
              ? t('bots.wecom.members.save', 'Save name')
              : t('bots.wecom.members.add', 'Add member')}
          </Button>
        </form>
      </div>
    </BotConnectorSection>
  )
}
