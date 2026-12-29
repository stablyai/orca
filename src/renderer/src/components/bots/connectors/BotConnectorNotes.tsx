// What a connector's page says over its sections, each with the one button that settles it.
import React from 'react'
import { Button } from '@/components/ui/button'
import { BotConnectorSection } from './bot-connector-people'

export type BotConnectorNote = {
  key: string
  text: string
  button?: { label: string; onClick: () => void }
}

export function BotConnectorNotes({
  notes
}: {
  notes: readonly BotConnectorNote[]
}): React.JSX.Element | null {
  return notes.length === 0 ? null : (
    <>
      {notes.map(({ key, text, button }) => (
        <BotConnectorSection key={key}>
          <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{text}</p>
          {button ? (
            <Button size="xs" variant="outline" className="mt-2" onClick={button.onClick}>
              {button.label}
            </Button>
          ) : null}
        </BotConnectorSection>
      ))}
    </>
  )
}
