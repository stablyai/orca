import type React from 'react'
import { useId, useState } from 'react'
import { useRequiredField } from '@/components/ui/field-error'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboStandingRole } from '../../../../shared/quibo/standing-roles'
import type { QuiboInternalTicketChoice } from './quibo-internal-ticket-choice'
import { standingRoleName } from './use-quibo-standing-sessions'

/** Whether the new ticket is internal, and for which standing agent. */
export function useQuiboInternalTicketFields({ roles, note }: QuiboInternalTicketChoice) {
  const [internal, setInternal] = useState(false)
  const [chosen, setChosen] = useState<QuiboStandingRole | null>(null)
  // An agent that stopped meanwhile is no longer chosen, so the form asks again.
  const role =
    chosen && roles.includes(chosen) ? chosen : !chosen && roles.length === 1 ? roles[0] : null
  const roleField = useRequiredField(role ?? '')
  return {
    internal,
    setInternal,
    role,
    setRole: setChosen,
    roleField,
    roles,
    note,
    validate: () => !internal || roleField.validate()
  }
}

type FieldsProps = {
  fields: ReturnType<typeof useQuiboInternalTicketFields>
  disabled: boolean
}

export function QuiboTicketKindField({
  fields: { internal, setInternal, roles, note },
  disabled
}: FieldsProps): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div className="space-y-1.5" data-testid="quibo-new-ticket-kind">
      {roles.length > 0 || internal ? (
        <>
          <Label id={id}>{t('quibo.shell.tasks.newKind', 'Kind')}</Label>
          <ToggleGroup
            type="single"
            variant="segmented-card"
            size="sm"
            value={internal ? 'internal' : 'normal'}
            disabled={disabled}
            aria-labelledby={id}
            onValueChange={(next) => next && setInternal(next === 'internal')}
          >
            <ToggleGroupItem value="normal">
              {t('quibo.shell.tasks.kindNormal', 'Normal')}
            </ToggleGroupItem>
            <ToggleGroupItem value="internal">
              {t('quibo.shell.tasks.internal', 'Internal')}
            </ToggleGroupItem>
          </ToggleGroup>
        </>
      ) : null}
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </div>
  )
}

export function QuiboAssignToField({
  fields: { internal, role, setRole, roleField, roles },
  disabled
}: FieldsProps): React.JSX.Element | null {
  const t = useTranslate()
  const id = useId()
  return internal ? (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{t('quibo.shell.tasks.newAssignTo', 'Assign to')}</Label>
      <Select
        value={role ?? ''}
        onValueChange={(next) => setRole(roles.find((entry) => entry === next) ?? null)}
        disabled={disabled || roles.length === 0}
      >
        <SelectTrigger id={id} className="w-full" {...roleField.props}>
          <SelectValue
            placeholder={t('quibo.shell.tasks.newAssignPlaceholder', 'Choose an agent')}
          />
        </SelectTrigger>
        <SelectContent>
          {roles.map((entry) => (
            <SelectItem key={entry} value={entry}>
              {standingRoleName(t, entry)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {roleField.hint}
      <p className="text-xs text-muted-foreground">
        {t(
          'quibo.shell.tasks.newAssignNote',
          'Shows who the ticket is for. The agent is not told and does not start on it by itself.'
        )}
      </p>
    </div>
  ) : null
}
