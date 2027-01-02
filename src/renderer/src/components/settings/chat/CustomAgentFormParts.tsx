import { createContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { DialogFooter } from '../../ui/dialog'
import { DialogCancel } from '../../ui/dialog-parts'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Textarea } from '../../ui/textarea'

type CustomAgentCoreForm = {
  name: string
  id: string
  idTouched: boolean
  command: string
  argsText: string
  envText: string
}

export const CustomAgentDirtyContext = createContext<((dirty: boolean) => void) | undefined>(
  undefined
)

export function CustomAgentFormFooter({
  saving,
  isEditing,
  onCancel
}: {
  saving: boolean
  isEditing: boolean
  onCancel?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="border-t border-border/70 pt-4">
      <DialogFooter>
        {onCancel ? (
          <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onCancel}>
            {t('auto.components.ui.dialog-parts.cancel', 'Cancel')}
          </Button>
        ) : (
          <DialogCancel disabled={saving} />
        )}
        <Button type="submit" size="sm" disabled={saving}>
          {isEditing
            ? t('settings.chat.customAcp.saveChanges', 'Save changes')
            : t('settings.chat.customAcp.addButton', 'Add agent')}
        </Button>
      </DialogFooter>
    </div>
  )
}

export function CustomAgentCoreFields<Form extends CustomAgentCoreForm>({
  baseId,
  isEditing,
  derivedId,
  form,
  setForm,
  placeholders
}: {
  baseId: string
  isEditing: boolean
  derivedId: string
  form: Form
  setForm: React.Dispatch<React.SetStateAction<Form>>
  placeholders: Record<'name' | 'id' | 'command' | 'args' | 'env', string>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <section className="space-y-3">
        <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t('settings.chat.customAcp.sectionIdentity', 'Identity')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-name`}>
              {t('settings.chat.customAcp.nameLabel', 'Name')}
            </Label>
            <Input
              id={`${baseId}-name`}
              value={form.name}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              placeholder={placeholders.name}
              autoFocus
              autoComplete="off"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-id`}>{t('settings.chat.customAcp.idLabel', 'ID')}</Label>
            <Input
              id={`${baseId}-id`}
              variant="code"
              value={derivedId}
              disabled={isEditing}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, id: event.target.value, idTouched: true }))
              }
              placeholder={placeholders.id}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          {t('settings.chat.customAcp.sectionLaunch', 'Launch')}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-command`}>
              {t('settings.chat.customAcp.commandLabel', 'Command')}
            </Label>
            <Input
              id={`${baseId}-command`}
              variant="code"
              value={form.command}
              onChange={(event) => setForm((prev) => ({ ...prev, command: event.target.value }))}
              placeholder={placeholders.command}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-args`}>
              {t('settings.chat.customAcp.argsLabel', 'Arguments')}
            </Label>
            <Input
              id={`${baseId}-args`}
              variant="code"
              value={form.argsText}
              onChange={(event) => setForm((prev) => ({ ...prev, argsText: event.target.value }))}
              placeholder={placeholders.args}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-env`}>
            {t('settings.chat.customAcp.envLabel', 'Environment variables (optional)')}
          </Label>
          <Textarea
            id={`${baseId}-env`}
            variant="code"
            value={form.envText}
            onChange={(event) => setForm((prev) => ({ ...prev, envText: event.target.value }))}
            placeholder={placeholders.env}
            rows={2}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.chat.customAcp.envHelp',
              'One KEY=value pair per line, passed to the agent process.'
            )}
          </p>
        </div>
      </section>
    </>
  )
}
