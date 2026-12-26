import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { Bot } from '#shared/bot-types'
import { smartReplyMembers } from '#shared/bots/groups/bot-group-smart-replies'

export function BotGroupSmartRepliesDialog({
  group,
  bots,
  onChange,
  close
}: {
  group: BotGroup
  bots: readonly Bot[]
  onChange: (group: BotGroup) => void
  close: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [initial] = useState(group)
  const members = smartReplyMembers(initial, bots)
  const [topics, setTopics] = useState(() =>
    group.replyMode.kind === 'mentions' ? (group.replyMode.smart ?? {}) : {}
  )
  const [configured, setConfigured] = useState(false)
  const [key, setKey] = useState('')
  const [remove, setRemove] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const api = window.api.botGroupJev
  useEffect(() => {
    void api?.configured(group.id).then(setConfigured, () => setError(true))
  }, [api, group.id])
  async function submit() {
    if (!api) {
      setError(true)
      return
    }
    setSaving(true)
    setError(false)
    try {
      const updated = await api.save({
        groupId: initial.id,
        revision: initial.revision,
        topics,
        key: key.trim() || (remove ? null : undefined)
      })
      onChange(updated)
      close()
    } catch {
      setError(true)
    }
    setSaving(false)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          close()
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('bots.groups.smart', 'Smart replies')}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.groups.smartHint',
              'Add optional keywords separated by commas. Short follow-ups can continue with the last recipient for 15 minutes. An @mention always wins.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="scrollbar-sleek max-h-[35vh] space-y-2 overflow-y-auto">
          {members.map(({ id, name }) => (
            <label key={id} className="flex items-center gap-3 text-sm">
              <span className="w-28 shrink-0 truncate" title={name}>
                {name}
              </span>
              <Input
                value={topics[id] ?? ''}
                maxLength={160}
                onChange={(event) => setTopics({ ...topics, [id]: event.target.value })}
                placeholder={t('bots.groups.smartTopics', 'Keywords (optional)')}
              />
            </label>
          ))}
        </div>
        {api && (
          <div className="space-y-2">
            <label className="block space-y-1 text-sm">
              <span>{t('bots.groups.smartKey', 'Jev API key for this group (optional)')}</span>
              <Input
                type="password"
                autoComplete="off"
                maxLength={512}
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder={
                  configured && !remove
                    ? t('bots.groups.smartSaved', 'Key saved on this computer')
                    : t('bots.groups.smartLocal', 'Local rules only')
                }
              />
            </label>
            {configured && !key && (
              <Button size="sm" variant="outline" onClick={() => setRemove(!remove)}>
                {remove
                  ? t('bots.groups.smartKeep', 'Keep key')
                  : t('bots.groups.smartRemove', 'Remove key on save')}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              {t(
                'bots.groups.smartPrivacy',
                'With a key, unclear sends share message excerpts, member names, keywords and the previous exchange with TypeSafe. Without a match, mention a bot to send.'
              )}
            </p>
          </div>
        )}
        {group.revision !== initial.revision && (
          <p role="alert" className="text-sm text-destructive">
            {t('bots.groups.smartStale', 'This group changed. Reopen settings to try again.')}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t(
              'bots.groups.smartKeyError',
              'Could not save smart replies. Reopen settings and check secure storage.'
            )}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={saving || group.revision !== initial.revision}
            onClick={() => void submit()}
          >
            {t('common.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
