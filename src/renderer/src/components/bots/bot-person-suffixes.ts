// @protected-copy scope=file
// The label after a guest's or external person's name. A language pack may only translate the label:
// it must never drop or change the name it follows, which is how the owner tells who gets access.
import {
  connectorPersonName,
  type PersonSuffixes,
  type StructuredPersonName
} from '../../../../shared/bots/connector-person-name'

/** Any translator: the labels take no values. */
type Translate = (key: string, fallback: string) => string

export function botPersonSuffixes(t: Translate): PersonSuffixes {
  return {
    guest: t('bots.people.guestSuffix', ' (guest)'),
    external: t('bots.people.externalSuffix', ' (external)')
  }
}

/** A person's name with their standing worded in the language shown now. */
export function botPersonName(t: Translate, person: StructuredPersonName): string {
  return connectorPersonName(person, botPersonSuffixes(t))
}
