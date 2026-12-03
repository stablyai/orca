import { botErrorText } from './bot-presentation'
import { translate } from '@/i18n/i18n'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { useTranslate } from '@/i18n/use-translate'
import { useState } from 'react'
import { ChevronDown, Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { Bot } from '../../../../shared/bot-types'
import { botTarget } from '@/lib/bot-hosts'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { BOTS_GROUP_RESPONSIBILITY_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { BotGroup, BotGroupReplyMode } from '../../../../shared/bots/bot-group'
import {
  botGroupDraftAudience,
  formatBotGroupAudience
} from '../../../../shared/bots/bot-group-mentions'
import { toast } from 'sonner'
import { BotAvatar } from './BotAvatar'
import { BotGroupResponsibilityForm } from './BotGroupResponsibilityForm'

export function BotGroupReplyPicker({
  group,
  bots,
  draft,
  onChange
}: {
  group: BotGroup
  bots: readonly Bot[]
  draft: string | null
  onChange: (group: BotGroup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const bots = useBots().filter(
    (bot) => bot.hostId === group.hostId && group.members.some((member) => member.botId === bot.id)
  )
  const mode = group.replyMode
  const capability = useStructuredAgentSessionHostCapabilityState(
    open && group.hostId !== 'local' ? botTarget(group) : null,
    BOTS_GROUP_RESPONSIBILITY_RUNTIME_CAPABILITY
  )
  const canConfigure = group.hostId === 'local' || capability === 'supported'
  const label = formatBotGroupAudience(
    draft === null ? 'invalid' : botGroupDraftAudience(draft, group, bots),
    group,
    bots,
    translate
  )
  const choose = async (
    change:
      | { replyMode: BotGroupReplyMode }
      | { responsibility: NonNullable<BotGroup['responsibility']> }
  ) => {
    setSaving(true)
    try {
      const result = await callBotGroupRpc<{ group: BotGroup }>(group, 'bots.groups.update', {
        groupId: group.id,
        revision: group.revision,
        ...change
      })
      // The host's bots-changed refreshes the catalog; the room takes the result now so its next send carries the new revision.
      onChange(result.group)
      setOpen(false)
      setEditing(false)
    } catch (error) {
      toast.error(botErrorText(error))
    }
    setSaving(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setEditing(false)
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          aria-label={t('bots.groups.repliesValue', 'Replies: {{value0}}', {
            value0: label
          })}
          className="max-w-64"
        >
          <span className="text-chat-foreground-faint">
            {t('bots.groups.repliesPrefix', 'Replies:')}
          </span>
          <span className="truncate text-chat-foreground">{label}</span>
          <ChevronDown className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={editing ? 'flex w-72 flex-col' : 'flex w-56 flex-col'}
        wheelScroll
      >
        {editing ? (
          <BotGroupResponsibilityForm
            bots={bots}
            settings={group.responsibility}
            saving={saving}
            onSave={(responsibility) => void choose({ responsibility })}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <>
            <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">
              {t('bots.groups.whoAnswers', 'Who answers your messages')}
            </div>
            <div className="popover-scroll-content scrollbar-sleek">
              {bots.map((bot) => (
                <Button
                  key={bot.id}
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => void choose({ replyMode: { kind: 'bot', botId: bot.id } })}
                  disabled={saving}
                >
                  <BotAvatar bot={bot} className="size-5" />
                  <span className="flex-1 truncate text-left">{bot.name}</span>
                  {mode.kind === 'bot' && mode.botId === bot.id ? (
                    <Check className="size-4" />
                  ) : null}
                </Button>
              ))}
            </div>
            {(['all', 'mentions'] as const).map((kind) => (
              <Button
                key={kind}
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                onClick={() => void choose({ replyMode: { kind } })}
                disabled={saving}
              >
                <span className="flex-1 text-left">
                  {kind === 'all'
                    ? t('bots.groups.allBots', 'All bots')
                    : t('bots.groups.onlyWhenMentioned', 'Only when mentioned')}
                </span>
                {mode.kind === kind && !group.responsibility ? <Check className="size-4" /> : null}
              </Button>
            ))}
            {canConfigure ? (
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                disabled={saving}
                onClick={() => setEditing(true)}
              >
                <span className="flex-1 text-left">
                  {t('bots.groups.byResponsibility', 'By responsibility')}
                </span>
                {group.responsibility ? <Check className="size-4" /> : null}
              </Button>
            ) : null}
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
