// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useId, useState } from 'react'
import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { ConnectorPluginApp } from '#shared/connector-bot-plugin-contract'

function LoginField(p: {
  field: ConnectorPluginApp['fields'][number]
  value: string
  missing: boolean
  busy: boolean
  first: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const id = useId()
  const { title, description, secret } = p.field
  const missing = useFieldError(p.missing)
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{title}</Label>
      <Input
        id={id}
        autoFocus={p.first}
        type={secret ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
        disabled={p.busy}
        aria-required
        {...missing.props}
        value={p.value}
        onChange={(event) => p.onChange(event.target.value)}
      />
      {missing.hint}
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
    </div>
  )
}

/** The boxes that a plugin asks for, in its own words. */
export function PluginFieldsForm({
  fields,
  busy,
  initial,
  saved,
  onUnsavedChange,
  onEdit,
  onSubmit,
  above,
  children
}: {
  fields: ConnectorPluginApp['fields']
  busy: boolean
  initial?: Record<string, string>
  /** What the host already keeps of them. */
  saved?: Record<string, string>
  onUnsavedChange: (unsaved: boolean) => void
  onEdit?: () => void
  onSubmit: (typed: Record<string, string>) => void
  above?: React.ReactNode
  /** With the button that submits it. */
  children: React.ReactNode
}): React.JSX.Element {
  const [typed, setTyped] = useState<Record<string, string>>(initial ?? {})
  const [attempted, setAttempted] = useSubmitAttempt()
  // A plugin may name a field "toString".
  const typedIn = (key: string): string => (Object.hasOwn(typed, key) ? typed[key]! : '')
  const unsaved = fields.some(
    ({ key }) => typedIn(key).trim() !== '' && typedIn(key) !== saved?.[key]
  )
  useEffect(() => {
    onUnsavedChange(unsaved)
    return () => onUnsavedChange(false)
  }, [unsaved, onUnsavedChange])
  // A secret goes as it was typed, as spaces can belong to it.
  const values = Object.fromEntries(
    fields.map(({ key, secret }) => [key, secret ? typedIn(key) : typedIn(key).trim()])
  )
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        setAttempted(true)
        if (!busy && Object.values(values).every(Boolean)) {
          onSubmit(values)
        }
      }}
    >
      {above}
      {fields.map((field, index) => (
        <LoginField
          key={field.key}
          field={field}
          value={typedIn(field.key)}
          busy={busy}
          first={index === 0}
          missing={attempted && !values[field.key]}
          onChange={(value) => {
            setTyped((before) => ({ ...before, [field.key]: value }))
            onEdit?.()
          }}
        />
      ))}
      {children}
    </form>
  )
}
