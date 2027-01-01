import type { AgentPickerChoice } from '../agent-picker-search-rows'

/** The first two bots' faces, as the rail's place for all of them. */
export function AgentModelPickerBotsIcon({
  bots: [first, second]
}: {
  bots: readonly AgentPickerChoice[]
}): React.JSX.Element {
  return second ? (
    <span className="relative size-5">
      <span className="absolute top-0 left-0 grid size-4 place-items-center">{first?.icon}</span>
      <span className="absolute right-0 bottom-0 grid size-4 origin-bottom-right scale-[.68] place-items-center rounded-full bg-popover ring-2 ring-popover">
        {second.icon}
      </span>
    </span>
  ) : (
    <>{first?.icon}</>
  )
}
