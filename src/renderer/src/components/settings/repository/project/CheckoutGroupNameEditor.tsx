import { useId, useState } from 'react'
import { Loader2, Pencil } from 'lucide-react'
import { CHECKOUT_GROUP_NAME_MAX_LENGTH } from '../../../../../../shared/project/grouping/checkout-group-display-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '../../../ui/popover'
import type { SettingsCheckoutGroup } from '../../navigation/settings-project-list'

export function CheckoutGroupNameEditor({
  group
}: {
  group: SettingsCheckoutGroup
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const label = t('settings.projects.groupDisplayName', 'Group display name')
  const saved = group.displayName === group.defaultName ? '' : group.displayName
  const trimmed = draft?.trim() ?? ''
  const name = trimmed === group.defaultName ? '' : trimmed

  async function save(displayName: string): Promise<void> {
    if (saving || displayName === saved) {
      return
    }
    setSaving(true)
    setFailed(false)
    try {
      await window.api.settings.setCheckoutGroupDisplayName({
        projectId: group.projectId,
        displayName
      })
      setDraft(null)
    } catch {
      setFailed(true)
    }
    setSaving(false)
  }

  return (
    <Popover
      open={draft !== null}
      onOpenChange={(open) => {
        if (!saving) {
          setDraft(open ? saved : null)
          setFailed(false)
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Pencil className="size-3.5" />
          {t('settings.projects.renameGroup', 'Rename group')}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 max-w-[var(--radix-popover-content-available-width)]"
        aria-label={label}
      >
        <form
          className="space-y-3 p-4"
          onSubmit={(event) => {
            event.preventDefault()
            void save(name)
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={inputId}>{label}</Label>
            <Input
              id={inputId}
              value={draft ?? ''}
              placeholder={group.defaultName}
              maxLength={CHECKOUT_GROUP_NAME_MAX_LENGTH}
              aria-describedby={`${inputId}-hint`}
              disabled={saving}
              onChange={(event) => {
                setDraft(event.currentTarget.value)
                setFailed(false)
              }}
            />
            <p id={`${inputId}-hint`} className="text-settings-detail text-muted-foreground">
              {t(
                'settings.projects.groupNameHint',
                'Only shown in Settings on this device. Checkout names stay the same.'
              )}
            </p>
            {failed ? (
              <p role="alert" className="text-settings-detail text-destructive">
                {t(
                  'settings.projects.groupNameFailed',
                  'Could not save the group name. Try again.'
                )}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving || !saved}
              onClick={() => void save('')}
            >
              {t('settings.projects.resetGroupName', 'Reset')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ms-auto"
              disabled={saving}
              onClick={() => setDraft(null)}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={saving || name === saved}>
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('common.save', 'Save')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
