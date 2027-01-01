// @protected-copy: the WeCom pairing card text the owner follows to claim the bot.
import React, { useState } from 'react'
import { Loader2, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { botMemberSource, type Bot } from '#shared/bot-types'
import { AttentionDot } from '../needs-you/AttentionDot'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import { BotHowToAsk } from '../connectors/BotHowToAsk'
import { runCardAction } from '../connectors/connector-card-actions'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { CopyFieldRow } from '../lark/BotLarkSetupSteps'
import type { WeComCardFace } from './bot-wecom-card-face'

export function WeComCardLead(p: {
  pairingCode?: string
  lastError?: string
  showError: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (p.pairingCode !== undefined) {
    return (
      <div className="mb-3 space-y-2 rounded-lg border border-border bg-card p-3">
        <div className="flex items-center gap-2">
          <AttentionDot />
          <p className="min-w-0 flex-1 text-xs font-medium text-foreground">
            {t('bots.wecom.card.pairingNeeded', 'Pairing needed')}
          </p>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.wecom.card.pairingHint',
            'In WeCom, open a direct message with this bot and send this pairing code to claim it:'
          )}
        </p>
        <CopyFieldRow
          text={p.pairingCode}
          label={t('bots.wecom.card.copyPairingCode', 'Copy pairing code')}
        />
      </div>
    )
  }
  return p.lastError && p.showError ? (
    <div className="mb-3 rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
      {p.lastError}
    </div>
  ) : null
}

function WeComAddByIdSection(p: {
  bot: Bot
  wecomBotId: string
  busy: boolean
  onBusyChange: (busy: boolean) => void
}): React.JSX.Element {
  const { bot, wecomBotId, busy, onBusyChange } = p
  const t = useTranslate()
  const [manualId, setManualId] = useState('')
  const [memberKind, setMemberKind] = useState<'person' | 'group'>('person')
  const userIdPlaceholder = t('bots.wecom.card.userIdPlaceholder', 'WeCom UserID or group ChatID')
  const groupIdPlaceholder = t('bots.wecom.card.groupIdPlaceholder', 'WeCom group ChatID')
  const groupMembers = bot.members.filter(
    (m) => botMemberSource(m) === 'wecom' && m.workspaceId === wecomBotId && m.kind === 'group'
  )

  const addManualMember = async (): Promise<void> => {
    const id = manualId.trim()
    if (!id) {
      return
    }
    const existing = bot.members.some(
      (m) => botMemberSource(m) === 'wecom' && m.workspaceId === wecomBotId && m.id === id
    )
    if (existing) {
      setManualId('')
      return
    }
    const kind = memberKind
    void runCardAction(onBusyChange, async () => {
      await updateBot(bot, {
        addMembers: [
          {
            id,
            name: id,
            source: 'wecom',
            workspaceId: wecomBotId,
            ...(kind === 'group' ? { kind: 'group' } : {})
          }
        ]
      })
      setManualId('')
    })
  }

  const removeGroupMember = (id: string): void => {
    void runCardAction(onBusyChange, async () => {
      await updateBot(bot, {
        removeMember: { id, source: 'wecom', workspaceId: wecomBotId }
      })
    })
  }

  return (
    <BotConnectorSection
      title={t('bots.wecom.card.membersById', 'Add by WeCom UserID or group ChatID')}
    >
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void addManualMember()
        }}
      >
        <Select
          value={memberKind}
          onValueChange={(v) => setMemberKind(v === 'group' ? 'group' : 'person')}
          disabled={busy}
        >
          <SelectTrigger
            size="sm"
            aria-label={t('bots.wecom.card.memberKindLabel', 'Member type')}
            className="w-32 shrink-0"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="person">{t('bots.wecom.card.memberKindUser', 'UserID')}</SelectItem>
            <SelectItem value="group">
              {t('bots.wecom.card.memberKindGroup', 'ChatID (group)')}
            </SelectItem>
          </SelectContent>
        </Select>
        <Input
          value={manualId}
          onChange={(e) => setManualId(e.target.value)}
          placeholder={memberKind === 'group' ? groupIdPlaceholder : userIdPlaceholder}
          aria-label={t('bots.wecom.card.userIdLabel', 'WeCom UserID or group ChatID')}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="submit" size="sm" variant="outline" disabled={busy || !manualId.trim()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus />}
          {t('bots.wecom.card.addMember', 'Add')}
        </Button>
      </form>
      {groupMembers.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {groupMembers.map((member) => (
            <li
              key={member.id}
              className="flex items-center gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs"
            >
              <span className="min-w-0 flex-1 truncate">
                {member.name || member.id}
                <span className="ml-1.5 text-muted-foreground">
                  {t('bots.wecom.card.groupTag', 'Group')}
                </span>
              </span>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={busy}
                aria-label={t('bots.wecom.card.removeGroup', 'Remove group {{name}}', {
                  name: member.name || member.id
                })}
                onClick={() => removeGroupMember(member.id)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </BotConnectorSection>
  )
}

export function WeComCardBody(p: {
  bot: Bot
  face: WeComCardFace
  teammate: boolean
  ready: boolean
  isLocal: boolean
  hostLabel: string
  howToAsk: string
  people: BotWhoCanAskService
  busy: boolean
  onBusyChange: (busy: boolean) => void
}): React.JSX.Element {
  const { bot, face, teammate, ready, isLocal, hostLabel, howToAsk, people, busy, onBusyChange } = p
  const t = useTranslate()
  return (
    <>
      <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
        <div className="mb-3 space-y-1.5 text-xs leading-5 text-muted-foreground">
          <p>
            <BotHowToAsk text={howToAsk} />
          </p>
          <p>
            {isLocal
              ? t('bots.wecom.card.listensLocal', 'Listens while {{host}} is awake.', {
                  host: hostLabel
                })
              : t('bots.wecom.card.listensServer', 'Listens while {{host}} is running.', {
                  host: hostLabel
                })}
          </p>
        </div>
      </BotConnectorSection>
      <BotConnectorSection
        title={t('bots.wecom.card.officeCapabilitiesTitle', 'Office capabilities')}
      >
        <p className="mb-3 text-xs leading-5 text-muted-foreground">
          {t(
            'bots.wecom.card.officeCapabilities',
            'Messaging and file transfer are supported. After granting "Available permissions" in the WeCom admin console, the bot can also manage schedules and to-dos, send, receive and search emails, query meetings, read and write docs and sheets, and query WeDrive and contacts (via the `orca wecom` tool on demand).'
          )}
        </p>
      </BotConnectorSection>
      {teammate || face.kind === 'unclaimed' ? null : (
        <BotWhoCanAskInsetList bot={bot} service={people} />
      )}
      {teammate || !ready ? null : (
        <WeComAddByIdSection
          bot={bot}
          wecomBotId={face.wecomBotId}
          busy={busy}
          onBusyChange={onBusyChange}
        />
      )}
    </>
  )
}
