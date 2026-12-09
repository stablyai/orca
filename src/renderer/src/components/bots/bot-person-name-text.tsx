// A person's name on one line where only the name shortens: a guest's or external person's label
// after it never does, so a long name can't make a guest look like a member.
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  connectorPersonParts,
  type StructuredPersonName
} from '../../../../shared/bots/connector-person-name'
import { botPersonSuffixes } from './bot-person-suffixes'

/** The name, truncating, then its label whole; without a label, the name alone as before. */
export function BotPersonNameText({
  person,
  className
}: {
  person: StructuredPersonName
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { name, label } = connectorPersonParts(person, botPersonSuffixes(t))
  if (!label) {
    return <span className={cn('min-w-0 truncate', className)}>{name}</span>
  }
  return (
    <span className={cn('flex min-w-0', className)}>
      <span className="min-w-0 truncate">{name}</span>
      <span className="shrink-0 whitespace-pre">{label}</span>
    </span>
  )
}

const MARKER = '\u0000person\u0000'

/**
 * A sentence naming a person ("{{person}} asked for access"), in the language's own order, where only the
 * name truncates. Falls back to the whole sentence, truncating, if a translation drops the placeholder.
 */
export function BotPersonSentenceText({
  sentence,
  person,
  className
}: {
  sentence: (person: string) => string
  person: StructuredPersonName
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const text = sentence(MARKER)
  const at = text.indexOf(MARKER)
  const { name, label } = connectorPersonParts(person, botPersonSuffixes(t))
  if (at === -1) {
    return <span className={cn('min-w-0 truncate', className)}>{sentence(name + label)}</span>
  }
  const before = text.slice(0, at)
  const after = label + text.slice(at + MARKER.length)
  return (
    <span className={cn('flex min-w-0', className)}>
      {before ? <span className="shrink-0 whitespace-pre">{before}</span> : null}
      <span className="min-w-0 truncate">{name}</span>
      {after ? <span className="shrink-0 whitespace-pre">{after}</span> : null}
    </span>
  )
}
