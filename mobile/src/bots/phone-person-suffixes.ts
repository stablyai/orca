// The label after a guest's or external person's name, in the phone's language. Only the label is
// translated: the name it follows is the one the connector sent.
import {
  connectorPersonName,
  connectorPersonParts,
  type PersonSuffixes,
  type StructuredPersonName
} from '../../../src/shared/bots/connector-person-name'

/** Any translator: the labels take no values. */
type Translate = (key: string, fallback: string) => string

export function phonePersonSuffixes(t: Translate): PersonSuffixes {
  return {
    guest: t('bots.people.guestSuffix', ' (guest)'),
    external: t('bots.people.externalSuffix', ' (external)')
  }
}

/** The name and its label apart, for a one-line row that shortens only the name. */
export function phonePersonParts(
  t: Translate,
  person: StructuredPersonName
): { name: string; label: string } {
  return connectorPersonParts(person, phonePersonSuffixes(t))
}

/** A sentence naming a person whose name comes first: the name, then the label and the rest, which a
 *  one-line row keeps whole. Null when the language puts words before the name. */
export function phonePersonSentenceParts(
  sentence: (person: string) => string,
  t: Translate,
  person: StructuredPersonName
): { name: string; rest: string } | null {
  const marker = '\u0000person\u0000'
  const text = sentence(marker)
  if (!text.startsWith(marker)) {
    return null
  }
  const { name, label } = phonePersonParts(t, person)
  return { name, rest: label + text.slice(marker.length) }
}

/** A person's name with their standing worded in the phone's language. */
export function phonePersonName(t: Translate, person: StructuredPersonName): string {
  return connectorPersonName(person, phonePersonSuffixes(t))
}
