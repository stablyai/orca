// An app whose URL has a blank: its site picked from a list, or its host typed behind Advanced,
// before the app is added.
import React, { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  botMcpAppHost,
  botMcpAppUrl,
  type BotMcpAppSite,
  type BotMcpAppUrlVariable
} from '#shared/bots/connectors/bot-mcp-apps'
import { AdvancedAddressField } from '../connectors/AdvancedAddressField'
import { BotAppStepHeading } from './BotAppStepParts'
import { sitePlace, urlVariableHint, urlVariableLabel } from './bot-app-url-variable-copy'
import type { BotMcpAppPreset } from './BotAppUrlStep'

export function BotAppUrlVariableForm({
  className,
  app,
  variable,
  onAdd,
  onUnsavedChange
}: {
  className: string
  app: BotMcpAppPreset
  variable: BotMcpAppUrlVariable
  onAdd: (url: string) => void
  onUnsavedChange?: (unsaved: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const fieldId = useId()
  const choices = 'choices' in variable ? variable.choices : null
  const initialValue = choices ? variable.default : ''
  const [value, setValue] = useState(initialValue)
  const [expanded, setExpanded] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const changeValue = (next: string): void => {
    setValue(next)
    onUnsavedChange?.(next !== initialValue)
  }
  return (
    <form
      className={className}
      onSubmit={(event) => {
        event.preventDefault()
        const filled = choices ? value : botMcpAppHost(value)
        if (filled === null) {
          setInvalid(true)
          setExpanded(true)
          return
        }
        onAdd(botMcpAppUrl(app, filled))
      }}
    >
      <BotAppStepHeading
        logo={app.logo}
        title={t('bots.apps.mcp.addTitle', 'Add {{app}}', { app: app.title })}
        line={app.line}
      />
      {choices ? (
        <SitePicker
          id={fieldId}
          label={urlVariableLabel(t, app.name, variable)}
          choices={choices}
          value={value}
          onValue={changeValue}
        />
      ) : 'hint' in variable ? (
        <AdvancedAddressField
          label={urlVariableLabel(t, app.name, variable)}
          placeholder={variable.placeholder}
          hint={urlVariableHint(t, app.name, variable.hint)}
          error={
            invalid
              ? t('bots.apps.mcp.hostInvalid', 'Enter a host name, like {{example}}.', {
                  example: variable.placeholder
                })
              : null
          }
          value={value}
          onValue={(next) => {
            changeValue(next)
            setInvalid(false)
          }}
          expanded={expanded}
          onExpanded={setExpanded}
        />
      ) : null}
      <div className="mt-5 flex justify-end">
        <Button type="submit" size="sm">
          {t('bots.apps.add', 'Add')}
        </Button>
      </div>
    </form>
  )
}

/** One compact select of the vendor's site names, the place muted beside each; no addresses. */
function SitePicker({
  id,
  label,
  choices,
  value,
  onValue
}: {
  id: string
  label: string
  choices: readonly BotMcpAppSite[]
  value: string
  onValue: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <Label htmlFor={id} className="mb-1.5">
        {label}
      </Label>
      <Select value={value} onValueChange={onValue}>
        <SelectTrigger id={id} className="w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.name}
              <span className="text-muted-foreground">· {sitePlace(t, choice)}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  )
}
