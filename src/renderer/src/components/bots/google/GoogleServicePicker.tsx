// @protected-copy scope=file
import React, { useId } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import gmailLogo from '@/assets/google-products/gmail.svg'
import calendarLogo from '@/assets/google-products/calendar.svg'
import driveLogo from '@/assets/google-products/drive.svg'
import docsLogo from '@/assets/google-products/docs.svg'
import sheetsLogo from '@/assets/google-products/sheets.svg'
import {
  GOOGLE_DEFAULT_CHOICES,
  googleChoices,
  type GoogleServiceChoice
} from '../../../../../shared/google/google-scopes'
import { googleChoiceDescription, googleChoiceLabel } from './google-copy'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useReadOnlyGmailAvailable } from './google-readonly-support'

// Google's own product icons, in their brand colors.
const LOGOS: Record<GoogleServiceChoice, readonly string[]> = {
  gmail: [gmailLogo],
  'gmail-readonly': [gmailLogo],
  calendar: [calendarLogo],
  files: [driveLogo, docsLogo, sheetsLogo]
}

/** The logos for these choices, in order. */
export function googleChoiceLogos(choices: readonly GoogleServiceChoice[]): string[] {
  return choices.flatMap((choice) => LOGOS[choice])
}

// Overlapping discs; the ring matches the surrounding surface so each disc cuts cleanly from the next.
export function GoogleLogoStack({
  logos,
  ringClassName = 'ring-card'
}: {
  logos: readonly string[]
  ringClassName?: string
}): React.JSX.Element {
  return (
    <span className="isolate flex shrink-0 items-center -space-x-1.5">
      {logos.map((logo, index) => (
        <span
          key={logo}
          className={cn(
            'relative flex size-7 shrink-0 items-center justify-center rounded-full bg-muted ring-2',
            ringClassName
          )}
          style={{ zIndex: logos.length - index }}
        >
          <img src={logo} alt="" className="size-4" />
        </span>
      ))}
    </span>
  )
}

function ChoiceLogos({
  choice,
  ringClassName = 'ring-card'
}: {
  choice: GoogleServiceChoice
  ringClassName?: string
}): React.JSX.Element {
  return (
    <span className="flex w-18 shrink-0">
      <GoogleLogoStack
        logos={LOGOS[choice]}
        ringClassName={cn(ringClassName, 'group-hover:ring-accent')}
      />
    </span>
  )
}

function Choice({
  choice,
  checked,
  showDescription,
  onChange,
  ringClassName
}: {
  choice: GoogleServiceChoice
  checked: boolean
  showDescription: boolean
  onChange: (checked: boolean) => void
  ringClassName?: string
}): React.JSX.Element {
  const id = useId()
  return (
    <label
      htmlFor={id}
      className="group flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent"
    >
      <ChoiceLogos choice={choice} ringClassName={ringClassName} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{googleChoiceLabel(choice)}</span>
        {showDescription ? (
          <span className="text-xs text-muted-foreground">{googleChoiceDescription(choice)}</span>
        ) : null}
      </span>
      <Checkbox id={id} checked={checked} onCheckedChange={(next) => onChange(next === true)} />
    </label>
  )
}

function GmailAccess({
  value,
  onChange
}: {
  value: 'gmail' | 'gmail-readonly'
  onChange: (value: 'gmail' | 'gmail-readonly') => void
}): React.JSX.Element {
  const t = useTranslate()
  const readId = useId()
  const manageId = useId()
  return (
    <RadioGroup
      aria-label={t('bots.google.gmailAccess.label', 'Gmail access')}
      value={value}
      onValueChange={(next) => {
        if (next === 'gmail' || next === 'gmail-readonly') {
          onChange(next)
        }
      }}
      className="mr-2 ml-16"
    >
      <label htmlFor={readId} className="flex cursor-pointer items-start gap-3">
        <RadioGroupItem id={readId} value="gmail-readonly" className="mt-0.5" />
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            {t('bots.google.gmailAccess.readOnly', 'Read only')}
          </span>
          <span className="text-xs text-muted-foreground">
            {t('bots.google.gmailAccess.readOnlyDescription', 'Search and read emails.')}
          </span>
        </span>
      </label>
      <label htmlFor={manageId} className="flex cursor-pointer items-start gap-3">
        <RadioGroupItem id={manageId} value="gmail" className="mt-0.5" />
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">
            {t('bots.google.gmailAccess.manage', 'Read, send and manage')}
          </span>
          <span className="text-xs text-muted-foreground">
            {t(
              'bots.google.gmailAccess.manageDescription',
              'Search and read emails, create drafts, send messages, archive emails, and manage labels.'
            )}
          </span>
        </span>
      </label>
    </RadioGroup>
  )
}

/** Gmail, Calendar, Drive/Docs/Sheets. Name lookup comes with any of them, so it has no box. */
export function GoogleServicePicker({
  target,
  value,
  onChange,
  offered = GOOGLE_DEFAULT_CHOICES,
  ringClassName
}: {
  target: RuntimeClientTarget
  value: readonly GoogleServiceChoice[]
  onChange: (next: GoogleServiceChoice[]) => void
  offered?: readonly GoogleServiceChoice[]
  ringClassName?: string
}): React.JSX.Element {
  const readOnlyAvailable = useReadOnlyGmailAvailable(target)
  return (
    <div className="-mx-2 space-y-1">
      {offered.map((choice) => {
        const gmail = choice === 'gmail' || choice === 'gmail-readonly'
        const gmailChoice = value.includes('gmail-readonly') ? 'gmail-readonly' : 'gmail'
        const checked = gmail
          ? value.includes('gmail') || value.includes('gmail-readonly')
          : value.includes(choice)
        return (
          <React.Fragment key={choice}>
            <Choice
              choice={gmail && !readOnlyAvailable ? gmailChoice : choice}
              checked={checked}
              showDescription={!gmail || !readOnlyAvailable}
              ringClassName={ringClassName}
              onChange={(next) =>
                onChange(
                  googleChoices(
                    next
                      ? [...value, choice]
                      : value.filter((entry) =>
                          gmail ? entry !== 'gmail' && entry !== 'gmail-readonly' : entry !== choice
                        )
                  )
                )
              }
            />
            {gmail && checked && readOnlyAvailable ? (
              <GmailAccess
                value={gmailChoice}
                onChange={(next) =>
                  onChange(
                    googleChoices([
                      ...value.filter((entry) => entry !== 'gmail' && entry !== 'gmail-readonly'),
                      next
                    ])
                  )
                }
              />
            ) : null}
          </React.Fragment>
        )
      })}
    </div>
  )
}
