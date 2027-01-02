import { useTranslate } from '@/i18n/use-translate'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

/** Lets programs outside Orca post in this room through the CLI. */
export function BotGroupExternalPostsSwitch({
  checked,
  disabled,
  onChange
}: {
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <Label htmlFor="bot-group-external-posts">
          {t('bots.groups.externalPosts', 'Allow posts from outside Orca')}
        </Label>
        <p id="bot-group-external-posts-hint" className="text-xs text-muted-foreground">
          {t(
            'bots.groups.externalPostsHint',
            'Any program on this computer that can run the orca command can post here. Its posts are marked and wake no bot.'
          )}
        </p>
      </div>
      <Switch
        id="bot-group-external-posts"
        aria-describedby="bot-group-external-posts-hint"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  )
}
