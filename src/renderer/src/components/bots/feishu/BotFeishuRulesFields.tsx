import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

export function BotFeishuRulesFields({
  dmAllowlist,
  groupChatIds,
  groupSenders,
  onDmAllowlist,
  onGroupChatIds,
  onGroupSenders,
  disabled,
  dmInvalid,
  groupInvalid,
  showGroup
}: {
  dmAllowlist: string
  groupChatIds: string
  groupSenders: string
  onDmAllowlist: (value: string) => void
  onGroupChatIds: (value: string) => void
  onGroupSenders: (value: string) => void
  disabled: boolean
  dmInvalid: boolean
  groupInvalid: boolean
  showGroup: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5">
        <Label htmlFor="feishu-dm-allowlist">
          {t('bots.feishu.dmAllowlist', 'Direct message allowlist (optional)')}
        </Label>
        <Textarea
          id="feishu-dm-allowlist"
          variant="code"
          className="min-h-16"
          placeholder={t('bots.feishu.dmAllowlistPlaceholder', 'ou_… (one per line)')}
          autoComplete="off"
          spellCheck={false}
          rows={2}
          value={dmAllowlist}
          onChange={(event) => onDmAllowlist(event.target.value)}
          disabled={disabled}
          aria-invalid={dmInvalid}
        />
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.feishu.dmAllowlistHelp',
            'The owner is always allowed. Add other open IDs that may direct-message this bot, one per line. People on this list can use the bot like its owner; what they can do depends on the bot’s permission mode, so only add people you trust.'
          )}
        </p>
      </div>
      {showGroup ? (
        <details className="text-sm" open>
          <summary className="cursor-pointer font-medium">
            {t('bots.feishu.groupSettings', 'Group chats (optional)')}
          </summary>
          <div className="mt-3 grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="feishu-group-chats">
                {t('bots.feishu.groupChatIds', 'Group chat IDs')}
              </Label>
              <Textarea
                id="feishu-group-chats"
                variant="code"
                className="min-h-16"
                placeholder={t('bots.feishu.groupChatIdsPlaceholder', 'oc_… (one per line)')}
                autoComplete="off"
                spellCheck={false}
                rows={2}
                value={groupChatIds}
                onChange={(event) => onGroupChatIds(event.target.value)}
                disabled={disabled}
                aria-invalid={groupInvalid}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="feishu-group-senders">
                {t('bots.feishu.groupSenders', 'Group sender open IDs (optional)')}
              </Label>
              <Textarea
                id="feishu-group-senders"
                variant="code"
                className="min-h-16"
                placeholder={t('bots.feishu.groupSendersPlaceholder', 'ou_… (one per line)')}
                autoComplete="off"
                spellCheck={false}
                rows={2}
                value={groupSenders}
                onChange={(event) => onGroupSenders(event.target.value)}
                disabled={disabled}
                aria-invalid={groupInvalid}
                aria-describedby="feishu-group-help"
              />
            </div>
            <p id="feishu-group-help" className="text-xs text-muted-foreground">
              {t(
                'bots.feishu.groupHelp',
                'The bot answers group messages only when someone @mentions it in one of these groups. Leave the sender list empty to allow every group member, or list the open IDs that may use the bot.'
              )}
            </p>
            {groupInvalid ? (
              <p role="alert" className="text-xs text-destructive">
                {t(
                  'bots.feishu.groupInvalid',
                  'Add at least one group chat ID (oc_…). Group sender open IDs are optional (ou_…).'
                )}
              </p>
            ) : null}
          </div>
        </details>
      ) : null}
      {dmInvalid ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'bots.feishu.dmInvalid',
            'Direct message allowlist entries must be open IDs that start with ou_.'
          )}
        </p>
      ) : null}
    </div>
  )
}
