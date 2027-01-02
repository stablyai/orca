import { createContext } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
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

export function CustomAgentFormHeader({
  title,
  description
}: {
  title: string
  description: string
}): React.JSX.Element {
  return (
    <div className="border-b border-border/70 pb-4">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
    </div>
  )
}

/** The fields most agents never need, folded away. */
export function CustomAgentAdvancedSection({
  id,
  open,
  onToggle,
  hint,
  children
}: {
  id: string
  open: boolean
  onToggle: () => void
  hint: string
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="rounded-lg border border-border/70 bg-muted/15">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
      >
        <span className="flex items-center gap-1.5">
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
              open && 'rotate-90'
            )}
          />
          {t('settings.chat.customAcp.advancedLabel', 'Advanced options')}
        </span>
        <span className="text-[11px] font-normal text-muted-foreground/80">{hint}</span>
      </button>
      <Collapse open={open} keepMounted id={id}>
        <div className="border-t border-border/70 px-3.5 pt-1 pb-3.5">{children}</div>
      </Collapse>
    </div>
  )
}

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
