// The Hotel's filter choices, from who is here now. Bots are host-scoped (the same bot id can exist on
// two computers), so a bot choice is its host and id, named by the computer when names collide.
import type { HotelHostInfo } from './hotel-inventory'
import type { HotelResident } from './hotel-residents'

type Option = [value: string, label: string]

/** The bot filter value a resident matches, or null when it works for no bot. */
export function hotelBotFilterKey(resident: Pick<HotelResident, 'hostId' | 'bot'>): string | null {
  return resident.bot ? `${resident.hostId}|${resident.bot.id}` : null
}

export function hotelFilterOptions(
  residents: readonly HotelResident[],
  hosts: ReadonlyMap<string, HotelHostInfo>,
  zoneNames: ReadonlyMap<string, string>
): { projects: Option[]; bots: Option[]; hosts: Option[] } {
  const projects = new Map<string, string>()
  const bots = new Map<string, { name: string; hostId: string }>()
  for (const resident of residents) {
    const zone = `${resident.hostId}|${resident.projectId}`
    projects.set(zone, zoneNames.get(zone) ?? resident.projectName)
    const botKey = hotelBotFilterKey(resident)
    if (botKey && resident.bot) {
      bots.set(botKey, { name: resident.bot.name, hostId: resident.hostId })
    }
  }
  const named = new Map<string, number>()
  for (const bot of bots.values()) {
    named.set(bot.name, (named.get(bot.name) ?? 0) + 1)
  }
  const botOptions = new Map<string, string>()
  for (const [key, bot] of bots) {
    botOptions.set(
      key,
      (named.get(bot.name) ?? 0) > 1
        ? `${bot.name} · ${hosts.get(bot.hostId)?.label ?? bot.hostId}`
        : bot.name
    )
  }
  const sorted = (map: Map<string, string>): Option[] =>
    [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const hostOptions = [...hosts.values()]
    .filter((host) => residents.some((resident) => resident.hostId === host.id))
    .map((host): Option => [host.id, host.label])
  return { projects: sorted(projects), bots: sorted(botOptions), hosts: hostOptions }
}
