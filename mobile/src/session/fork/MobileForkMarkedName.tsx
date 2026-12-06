import { Fragment } from 'react'
import { Text } from '../../ui/primitives'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { mobileForkMark, mobileForkMarkedNameParts } from './mobile-fork-marked-name'

/** Nested in a title's Text: the muted "Fork ·" mark and the name, in the locale's order. */
export function MobileForkMarkedName({ name }: { name: string }): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <>
      {mobileForkMarkedNameParts(t).map((part) => (
        <Fragment key={part.key}>
          {part.kind === 'mark' ? (
            <Text className="text-muted-foreground">{mobileForkMark(t)}</Text>
          ) : part.kind === 'name' ? (
            name
          ) : (
            part.text
          )}
        </Fragment>
      ))}
    </>
  )
}
