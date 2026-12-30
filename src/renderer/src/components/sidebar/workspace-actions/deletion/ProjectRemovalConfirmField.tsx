import type React from 'react'
import { useId } from 'react'
import { Trans } from 'react-i18next'
import { Input } from '@/components/ui/input'
import { i18n } from '@/i18n/i18n'

// Copied text can carry invisible direction marks around the project name.
const SPACE_OR_DIRECTION_MARK = /[\s\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

export function normalizeProjectRemovalConfirmName(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && SPACE_OR_DIRECTION_MARK.test(value[start])) {
    start++
  }
  while (end > start && SPACE_OR_DIRECTION_MARK.test(value[end - 1])) {
    end--
  }
  return value.slice(start, end)
}

export function typedProjectNameMatches(typed: string, expectedName: string): boolean {
  const expected = normalizeProjectRemovalConfirmName(expectedName)
  return expected.length > 0 && normalizeProjectRemovalConfirmName(typed) === expected
}

export function ProjectRemovalConfirmField({
  formId,
  expectedName,
  value,
  onChange,
  onSubmit
}: {
  formId: string
  expectedName: string
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
}): React.JSX.Element {
  const inputId = useId()
  const canConfirm = typedProjectNameMatches(value, expectedName)

  return (
    <form
      id={formId}
      onSubmit={(event) => {
        event.preventDefault()
        if (canConfirm) {
          onSubmit()
        }
      }}
    >
      <div className="space-y-2">
        <label htmlFor={inputId} className="block text-[13px] leading-[18px] text-muted-foreground">
          <Trans
            i18n={i18n}
            i18nKey="projectRemoval.confirmNameLabel"
            defaults="Type <name>{{name}}</name> to confirm"
            values={{ name: expectedName }}
            components={{ name: <span className="break-all font-medium text-foreground" /> }}
          />
        </label>
        <Input
          id={inputId}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          placeholder={expectedName}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </form>
  )
}
