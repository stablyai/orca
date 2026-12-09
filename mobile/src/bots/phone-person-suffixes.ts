// The label after a guest's or external person's name, in the phone's language. Only the label is
// translated: the name it follows is the one the connector sent.
import {
  connectorPersonName,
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

/** A person's name with their standing worded in the phone's language. */
export function phonePersonName(t: Translate, person: StructuredPersonName): string {
  return connectorPersonName(person, phonePersonSuffixes(t))
}
