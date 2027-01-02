import { HostNameBadge } from './SettingsHostBadge'

const SLOT = '\uE000'

/** Stands for the computer at `index` of `names` in translated text, so each language places it itself. */
export function hostNameSlot(index: number): string {
  return `${SLOT}${index}${SLOT}`
}

/** Text whose slots show as badges; each badge stays on one line with the word before it. */
export function HostNamesInText({
  text,
  names,
  hereIndex
}: {
  text: string
  names: readonly string[]
  hereIndex?: number
}): React.JSX.Element {
  return (
    <>
      {text.split(/([^\s\uE000]*\s*\uE000\d+\uE000)/).map((part) => {
        const [words, index] = part.split(SLOT)
        if (index === undefined) {
          return part
        }
        const name = names[Number(index)] ?? ''
        return (
          <span key={index} className="inline-flex max-w-full items-center gap-1 align-bottom">
            {words.trim()}
            <HostNameBadge name={name} here={Number(index) === hereIndex} title={name} />
          </span>
        )
      })}
    </>
  )
}
